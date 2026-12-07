/**
 * True permanent PDF content-redaction engine (`pdf.redact`).
 * Physically excises intersecting text operators/glyphs from page streams (or rasterizes pages
 * cleanly with Poppler `pdftoppm` and `sharp`), strips intersecting annotations and document
 * metadata, rewrites the document structure with `qpdf`, and fails closed if post-redaction
 * re-extraction detects any surviving sensitive text.
 *
 * Refusal Contract & Hard Bounds (fail-closed):
 * | Condition                                              | Refusal Type           | Limit / Rule                              |
 * | ------------------------------------------------------ | ---------------------- | ----------------------------------------- |
 * | Missing targets (`regions`, `patterns`, `preset`)      | UnsupportedOptionError | >= 1 of regions, patterns, preset         |
 * | `regions` / `patterns` count or length exceeded        | UnsupportedOptionError | max 500 regions; 100 patterns x 256 chars |
 * | Invalid region coords, page, color, dpi, overlayText   | UnsupportedOptionError | dpi 150..300; overlayText <= 64, 1-line   |
 * | Invalid `pages` range or page outside document count   | InvalidPageRangeError  | 1 <= page <= N; parsePageRanges syntax    |
 * | Intersecting image/Form/Type3 in `stream` mode         | PdfPostprocessError    | auto escalates page; stream fails closed  |
 * | `pdftoppm` or `qpdf` binary missing when needed        | EngineUnavailableError | launchSandboxedBinary bounded run         |
 * | Post-redaction text re-extraction still leaks target   | PdfPostprocessError    | auto escalates once; else fail closed     |
 * | Raster pixel count over input pixel ceiling            | InputPixelLimitError   | MAX_RASTER_PAGE_PIXELS / assertInputPixels|
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFRef,
  type PDFDocument,
} from 'pdf-lib';
import {
  EngineUnavailableError,
  InvalidPageRangeError,
  PdfPostprocessError,
  UnsupportedOptionError,
  type PdfRedactMode,
  type PdfRedactOptions,
  type PdfRedactPreset,
  type PdfRedactRegion,
} from '../../types';
import {
  SandboxedBufferLimitError,
  SandboxedMemoryLimitError,
  SandboxedProcessError,
  SandboxedTimeoutError,
  rethrowSandboxUnavailable,
} from '../../security/process-sandbox';
import { launchSandboxedBinary } from '../../security/sandbox-launcher';
import { cleanupWorkerSandboxDir, createWorkerSandboxDir } from '../../../worker/sandbox';
import { POPPLER_MEMORY_LIMIT_MB, PPM_PAGE_MAX_BYTES, parsePpmHeader } from '../../../worker/poppler-ppm';
import { assertInputPixels } from '../image-input-limits';
import { InflateBudget } from '../bounded-inflate';
import { parsePageRanges } from '../page-range';
import { checkOpenedPdfRasterPageBudget, loadPdfDocument, openPdfForEditing, type PdfAccess } from '../pdf-access';
import { readPdfPageFrames } from '../pdf-page-frames';
import {
  assertPdfRasterPageBudget,
  displayedSizePoints,
  pxToPdfUserSpace,
  renderedSizePixels,
  type PdfPageFrame,
} from '../pdf-page-geometry';
import { PdfStructureError } from '../pdf-document';
import { runPdfTextJob } from '../pdf-text-geometry';
import { parsePdfColor, type ParsedPdfColor } from './color';
import { QPDF_COMPACT_OUTPUT_ARGS, runQpdfToBuffer, withQpdfDocument } from './qpdf-run';
import {
  MAX_REDACT_PATTERN_CHARS,
  MAX_REDACT_PATTERNS,
  collectPatternRedactionRects,
  findPatternMatchesInText,
  type PdfRedactionRect,
} from './redact-patterns';
import { redactPageContentStream } from './redact-stream';
import { resolveBinaryPath } from './utils';

export const MAX_REDACT_REGIONS = 500;
export const MAX_OVERLAY_TEXT_CHARS = 64;
export const MIN_REDACT_DPI = 150;
export const MAX_REDACT_DPI = 300;
export const DEFAULT_REDACT_DPI = 200;
const MAX_REGION_COORDINATE = 100_000;
const MAX_ANNOTATIONS_SCAN = 10_000;
const VERIFY_OVERLAP_FRACTION = 0.25;
const RENDER_TIMEOUT_MS = 60_000;
const RENDER_DIAGNOSTIC_BUFFER = 1024 * 1024;
const PDFTOPPM_CANDIDATES = ['/usr/bin/pdftoppm', '/usr/local/bin/pdftoppm', '/opt/homebrew/bin/pdftoppm'];

const ALLOWED_REDACT_KEYS = new Set([
  'regions',
  'patterns',
  'caseSensitive',
  'preset',
  'pages',
  'color',
  'overlayText',
  'mode',
  'stripMetadata',
  'dpi',
]);

const ALLOWED_REGION_KEYS = new Set(['page', 'x', 'y', 'width', 'height']);
const ALLOWED_MODES: ReadonlySet<PdfRedactMode> = new Set(['auto', 'stream', 'rasterize']);
const ALLOWED_PRESETS: ReadonlySet<PdfRedactPreset> = new Set(['pii', 'strict']);
const LINE_BREAK_PATTERN = /[\r\n\u2028\u2029]/;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const DEFAULT_FILL_COLOR: ParsedPdfColor = { r: 0, g: 0, b: 0, byteR: 0, byteG: 0, byteB: 0 };

export interface PdfRedactRun {
  signal?: AbortSignal;
}

export interface ValidatedPdfRedactOptions {
  regions: PdfRedactRegion[];
  patterns: string[];
  caseSensitive: boolean;
  preset?: PdfRedactPreset;
  pages?: string;
  color: ParsedPdfColor;
  overlayText?: string;
  mode: PdfRedactMode;
  stripMetadata: boolean;
  dpi: number;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateRegionEntry(raw: unknown, index: number): PdfRedactRegion {
  if (!isPlainRecord(raw)) {
    throw new UnsupportedOptionError(`Option "regions[${index}]" must be an object.`);
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_REGION_KEYS.has(key)) {
      throw new UnsupportedOptionError(`Unsupported property "${key}" in regions[${index}].`);
    }
  }
  const { page, x, y, width, height } = raw;
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > MAX_REGION_COORDINATE) {
    throw new UnsupportedOptionError(`Option "regions[${index}].page" must be a positive integer.`);
  }
  for (const [name, val, minVal] of [
    ['x', x, 0],
    ['y', y, 0],
    ['width', width, Number.MIN_VALUE],
    ['height', height, Number.MIN_VALUE],
  ] as const) {
    if (typeof val !== 'number' || !Number.isFinite(val) || val < minVal || val > MAX_REGION_COORDINATE) {
      throw new UnsupportedOptionError(`Option "regions[${index}].${name}" must be a finite valid coordinate.`);
    }
  }
  return {
    page,
    x: x as number,
    y: y as number,
    width: width as number,
    height: height as number,
  };
}

function validateRedactPatterns(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new UnsupportedOptionError('Option "patterns" must be an array of strings.');
  }
  if (raw.length > MAX_REDACT_PATTERNS) {
    throw new UnsupportedOptionError(`Option "patterns" exceeds maximum of ${MAX_REDACT_PATTERNS} entries.`);
  }
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const pat = raw[i];
    if (typeof pat !== 'string' || pat.length === 0) {
      throw new UnsupportedOptionError(`Option "patterns[${i}]" must be a non-empty string.`);
    }
    if (pat.length > MAX_REDACT_PATTERN_CHARS) {
      throw new UnsupportedOptionError(`Option "patterns[${i}]" exceeds ${MAX_REDACT_PATTERN_CHARS} characters.`);
    }
    if (pat.includes('\0')) {
      throw new UnsupportedOptionError(`Option "patterns[${i}]" contains NUL bytes.`);
    }
    out.push(pat);
  }
  return out;
}

function validateOptionalStringFlag(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new UnsupportedOptionError(`Option "${field}" must be a non-empty page range string.`);
  }
  return value.trim();
}

function validateOverlayTextOption(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new UnsupportedOptionError('Option "overlayText" must be a string.');
  }
  if (value.length > MAX_OVERLAY_TEXT_CHARS) {
    throw new UnsupportedOptionError(`Option "overlayText" exceeds ${MAX_OVERLAY_TEXT_CHARS} characters.`);
  }
  if (LINE_BREAK_PATTERN.test(value) || CONTROL_CHAR_PATTERN.test(value)) {
    throw new UnsupportedOptionError('Option "overlayText" must be a single line without control characters.');
  }
  return value;
}

function validateRedactDpi(raw: unknown): number {
  const dpi = raw ?? DEFAULT_REDACT_DPI;
  if (typeof dpi !== 'number' || !Number.isInteger(dpi) || dpi < MIN_REDACT_DPI || dpi > MAX_REDACT_DPI) {
    throw new UnsupportedOptionError(`Option "dpi" must be an integer between ${MIN_REDACT_DPI} and ${MAX_REDACT_DPI}.`);
  }
  return dpi;
}

function validateRedactColor(raw: unknown): ParsedPdfColor {
  if (raw === undefined) return DEFAULT_FILL_COLOR;
  if (typeof raw !== 'string') {
    throw new UnsupportedOptionError('Option "color" must be a color string.');
  }
  return parsePdfColor(raw, 'color');
}

function validateRedactRegionsList(raw: unknown): PdfRedactRegion[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new UnsupportedOptionError('Option "regions" must be an array.');
  }
  if (raw.length > MAX_REDACT_REGIONS) {
    throw new UnsupportedOptionError(`Option "regions" exceeds maximum of ${MAX_REDACT_REGIONS} items.`);
  }
  return raw.map((item, idx) => validateRegionEntry(item, idx));
}

/** Validates and normalizes `PdfRedactOptions`, rejecting empty or unbounded requests fail-closed. */
export function validatePdfRedactOptions(options: unknown): ValidatedPdfRedactOptions {
  if (!isPlainRecord(options)) {
    throw new UnsupportedOptionError('PDF redaction options must be an object.');
  }
  for (const key of Object.keys(options)) {
    if (!ALLOWED_REDACT_KEYS.has(key)) {
      throw new UnsupportedOptionError(`Unsupported property "${key}" in pdf.redact options.`);
    }
  }

  const regions = validateRedactRegionsList(options.regions);
  const patterns = validateRedactPatterns(options.patterns);
  let preset: PdfRedactPreset | undefined;
  if (options.preset !== undefined) {
    if (typeof options.preset !== 'string' || !ALLOWED_PRESETS.has(options.preset as PdfRedactPreset)) {
      throw new UnsupportedOptionError(`Unsupported preset "${String(options.preset)}".`);
    }
    preset = options.preset as PdfRedactPreset;
  }
  if (regions.length === 0 && patterns.length === 0 && preset === undefined) {
    throw new UnsupportedOptionError('PDF redaction requires at least one of "regions", "patterns", or "preset".');
  }

  const caseSensitive = options.caseSensitive ?? false;
  if (typeof caseSensitive !== 'boolean') {
    throw new UnsupportedOptionError('Option "caseSensitive" must be a boolean.');
  }
  const modeRaw = options.mode ?? 'auto';
  if (typeof modeRaw !== 'string' || !ALLOWED_MODES.has(modeRaw as PdfRedactMode)) {
    throw new UnsupportedOptionError(`Unsupported redaction mode "${String(modeRaw)}".`);
  }
  const stripMetadata = options.stripMetadata ?? true;
  if (typeof stripMetadata !== 'boolean') {
    throw new UnsupportedOptionError('Option "stripMetadata" must be a boolean.');
  }

  return {
    regions,
    patterns,
    caseSensitive,
    preset,
    pages: validateOptionalStringFlag(options.pages, 'pages'),
    color: validateRedactColor(options.color),
    overlayText: validateOverlayTextOption(options.overlayText),
    mode: modeRaw as PdfRedactMode,
    stripMetadata,
    dpi: validateRedactDpi(options.dpi),
  };
}

function rectsOverlap(
  a: { x0: number; y0: number; x1: number; y1: number },
  r: PdfRedactionRect
): boolean {
  return a.x1 > r.x && a.x0 < r.x + r.width && a.y1 > r.y && a.y0 < r.y + r.height;
}

function stripIntersectingAnnotations(
  pdfDoc: PDFDocument,
  pageNode: PDFDict,
  pageRects: readonly PdfRedactionRect[]
): void {
  const annotsArr = pdfDoc.context.lookupMaybe(pageNode.get(PDFName.of('Annots')), PDFArray);
  if (!annotsArr) return;

  const removedRefs = new Set<string>();
  const kept: unknown[] = [];
  const limit = Math.min(annotsArr.size(), MAX_ANNOTATIONS_SCAN);

  for (let i = 0; i < limit; i++) {
    const raw = annotsArr.get(i);
    const dict = pdfDoc.context.lookupMaybe(raw, PDFDict);
    const rectArr = dict ? pdfDoc.context.lookupMaybe(dict.get(PDFName.of('Rect')), PDFArray) : undefined;
    let shouldDrop = false;
    if (rectArr && rectArr.size() >= 4) {
      const nums = [0, 1, 2, 3].map((idx) => {
        const num = pdfDoc.context.lookupMaybe(rectArr.get(idx), PDFNumber);
        return num ? num.asNumber() : 0;
      });
      const box = {
        x0: Math.min(nums[0], nums[2]),
        y0: Math.min(nums[1], nums[3]),
        x1: Math.max(nums[0], nums[2]),
        y1: Math.max(nums[1], nums[3]),
      };
      shouldDrop = pageRects.some((r) => rectsOverlap(box, r));
    }
    if (shouldDrop) {
      if (raw instanceof PDFRef) removedRefs.add(raw.toString());
    } else {
      kept.push(raw);
    }
  }

  if (removedRefs.size === 0) return;

  // Also purge orphan Popups referencing a dropped annotation via /Parent or /IRT
  const finalKept = kept.filter((raw) => {
    const dict = pdfDoc.context.lookupMaybe(raw as never, PDFDict);
    if (!dict) return true;
    const parent = dict.get(PDFName.of('Parent'));
    const irt = dict.get(PDFName.of('IRT'));
    if (parent instanceof PDFRef && removedRefs.has(parent.toString())) return false;
    if (irt instanceof PDFRef && removedRefs.has(irt.toString())) return false;
    return true;
  });

  if (finalKept.length === 0) {
    pageNode.delete(PDFName.of('Annots'));
  } else {
    pageNode.set(PDFName.of('Annots'), pdfDoc.context.obj(finalKept as never[]));
  }

  const acroForm = pdfDoc.context.lookupMaybe(pdfDoc.catalog.get(PDFName.of('AcroForm')), PDFDict);
  const fields = acroForm ? pdfDoc.context.lookupMaybe(acroForm.get(PDFName.of('Fields')), PDFArray) : undefined;
  if (fields) {
    const survivingFields: unknown[] = [];
    for (let i = 0; i < Math.min(fields.size(), MAX_ANNOTATIONS_SCAN); i++) {
      const ref = fields.get(i);
      if (!(ref instanceof PDFRef && removedRefs.has(ref.toString()))) survivingFields.push(ref);
    }
    acroForm!.set(PDFName.of('Fields'), pdfDoc.context.obj(survivingFields as never[]));
  }
}

function stripDocumentMetadata(pdfDoc: PDFDocument): void {
  delete pdfDoc.context.trailerInfo.Info;
  for (const key of ['Metadata', 'Outlines', 'StructTreeRoot', 'MarkInfo', 'PieceInfo', 'Names']) {
    pdfDoc.catalog.delete(PDFName.of(key));
  }
  for (const page of pdfDoc.getPages()) {
    page.node.delete(PDFName.of('Metadata'));
    page.node.delete(PDFName.of('PieceInfo'));
  }
}

function userPointToDisplayedPixels(
  ux: number,
  uy: number,
  frame: PdfPageFrame,
  imgW: number,
  imgH: number
): [number, number] {
  const sideways = frame.rotation === 90 || frame.rotation === 270;
  const sourceW = sideways ? imgH : imgW;
  const sourceH = sideways ? imgW : imgH;
  const boxW = frame.cropBox.x1 - frame.cropBox.x0;
  const boxH = frame.cropBox.y1 - frame.cropBox.y0;
  const sx = ((ux - frame.cropBox.x0) / boxW) * sourceW;
  const sy = ((frame.cropBox.y1 - uy) / boxH) * sourceH;
  switch (frame.rotation) {
    case 90:
      return [sourceH - sy, sx];
    case 180:
      return [sourceW - sx, sourceH - sy];
    case 270:
      return [sy, sourceW - sx];
    default:
      return [sx, sy];
  }
}

function userRectToPixelBox(
  rect: PdfRedactionRect,
  frame: PdfPageFrame,
  imgW: number,
  imgH: number
): { px0: number; py0: number; px1: number; py1: number } {
  const corners = [
    userPointToDisplayedPixels(rect.x, rect.y, frame, imgW, imgH),
    userPointToDisplayedPixels(rect.x + rect.width, rect.y, frame, imgW, imgH),
    userPointToDisplayedPixels(rect.x, rect.y + rect.height, frame, imgW, imgH),
    userPointToDisplayedPixels(rect.x + rect.width, rect.y + rect.height, frame, imgW, imgH),
  ];
  const minX = Math.min(...corners.map((c) => c[0]));
  const maxX = Math.max(...corners.map((c) => c[0]));
  const minY = Math.min(...corners.map((c) => c[1]));
  const maxY = Math.max(...corners.map((c) => c[1]));
  return {
    px0: Math.max(0, Math.floor(minX)),
    py0: Math.max(0, Math.floor(minY)),
    px1: Math.min(imgW, Math.ceil(maxX)),
    py1: Math.min(imgH, Math.ceil(maxY)),
  };
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function paintRgbRects(
  rgbPixels: Buffer,
  width: number,
  height: number,
  pixelBoxes: ReadonlyArray<{ px0: number; py0: number; px1: number; py1: number }>,
  color: ParsedPdfColor
): void {
  for (const box of pixelBoxes) {
    for (let y = box.py0; y < box.py1; y++) {
      let idx = (y * width + box.px0) * 3;
      for (let x = box.px0; x < box.px1; x++) {
        rgbPixels[idx] = color.byteR;
        rgbPixels[idx + 1] = color.byteG;
        rgbPixels[idx + 2] = color.byteB;
        idx += 3;
      }
    }
  }
}

async function encodeRasterRedactedPng(params: {
  rgbPixels: Buffer;
  width: number;
  height: number;
  dpi: number;
  pixelBoxes: ReadonlyArray<{ px0: number; py0: number; px1: number; py1: number }>;
  color: ParsedPdfColor;
  overlayText?: string;
}): Promise<Buffer> {
  const { rgbPixels, width, height, dpi, pixelBoxes, color, overlayText } = params;
  paintRgbRects(rgbPixels, width, height, pixelBoxes, color);
  let pipeline = sharp(rgbPixels, { raw: { width, height, channels: 3 } }).withMetadata({ density: dpi });
  if (overlayText && overlayText.length > 0 && pixelBoxes.length > 0) {
    const luminance = 0.299 * color.r + 0.587 * color.g + 0.114 * color.b;
    const textFill = luminance < 0.5 ? '#FFFFFF' : '#000000';
    const escaped = escapeXml(overlayText);
    const labelNodes = pixelBoxes
      .map((box, index) => {
        const bw = Math.max(1, box.px1 - box.px0);
        const bh = Math.max(1, box.py1 - box.py0);
        const fontPx = Math.max(6, Math.min(Math.round(bh * 0.65), 36));
        const cx = box.px0 + bw / 2;
        const cy = box.py0 + bh / 2 + fontPx * 0.35;
        return (
          `<clipPath id="r${index}"><rect x="${box.px0}" y="${box.py0}" width="${bw}" height="${bh}"/></clipPath>` +
          `<text x="${cx}" y="${cy}" clip-path="url(#r${index})" font-family="sans-serif" font-size="${fontPx}" ` +
          `fill="${textFill}" text-anchor="middle">${escaped}</text>`
        );
      })
      .join('');
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${labelNodes}</svg>`);
    pipeline = pipeline.composite([{ input: svg }]);
  }
  return pipeline.png({ compressionLevel: 6 }).toBuffer();
}

async function rasterizePagesIntoDoc(params: {
  sourcePdf: Buffer;
  pdfDoc: PDFDocument;
  rasterPages: readonly number[];
  rectsByPage: ReadonlyMap<number, readonly PdfRedactionRect[]>;
  frames: readonly PdfPageFrame[];
  opts: ValidatedPdfRedactOptions;
  signal?: AbortSignal;
}): Promise<void> {
  const { sourcePdf, pdfDoc, rasterPages, rectsByPage, frames, opts, signal } = params;
  if (rasterPages.length === 0) return;

  const pdftoppmBin = resolveBinaryPath('PDFTOPPM_PATH', PDFTOPPM_CANDIDATES, 'pdftoppm');
  if (!pdftoppmBin) {
    throw new EngineUnavailableError('pdftoppm', 'Poppler pdftoppm binary is not installed or not found on PATH.');
  }

  assertPdfRasterPageBudget(frames, rasterPages, opts.dpi);
  await checkOpenedPdfRasterPageBudget(sourcePdf, () => rasterPages, opts.dpi);

  const sandboxDir = createWorkerSandboxDir('ec-pdf-redact-');
  try {
    const inputPath = path.join(sandboxDir, 'input.pdf');
    fs.writeFileSync(inputPath, sourcePdf, { mode: 0o600 });

    for (const pageNumber of rasterPages) {
      const frame = frames[pageNumber - 1];
      if (!frame) continue;
      const expectedPx = renderedSizePixels(frame, opts.dpi);
      assertInputPixels(expectedPx.width, expectedPx.height);

      const prefix = path.join(sandboxDir, `page-${pageNumber}`);
      const ppmPath = `${prefix}.ppm`;
      try {
        await launchSandboxedBinary(
          pdftoppmBin,
          ['-r', String(opts.dpi), '-f', String(pageNumber), '-l', String(pageNumber), '-cropbox', '-singlefile', inputPath, prefix],
          {
            cwd: sandboxDir,
            workDir: sandboxDir,
            readDirs: [sandboxDir],
            writeDirs: [sandboxDir],
            timeoutMs: RENDER_TIMEOUT_MS,
            maxBuffer: RENDER_DIAGNOSTIC_BUFFER,
            maxFileSize: PPM_PAGE_MAX_BYTES,
            memoryLimitMb: POPPLER_MEMORY_LIMIT_MB,
            networkIsolated: true,
            expectedOutputBytes: 0,
            autoStart: false,
            signal,
          }
        );
      } catch (err) {
        rethrowSandboxUnavailable(err);
        if (signal?.aborted) throw signal.reason ?? err;
        if (err instanceof SandboxedTimeoutError) throw new PdfPostprocessError('PDF redaction failed: rasterizer timed out.');
        if (err instanceof SandboxedMemoryLimitError) throw new PdfPostprocessError('PDF redaction failed: rasterizer exceeded memory limit.');
        if (err instanceof SandboxedBufferLimitError) throw new PdfPostprocessError('PDF redaction failed: rasterizer exceeded output limit.');
        if (err instanceof SandboxedProcessError) throw new PdfPostprocessError(`PDF redaction failed: rasterizer exited ${err.exitCode}.`);
        throw err;
      }

      if (!fs.existsSync(ppmPath)) {
        throw new PdfPostprocessError(`PDF redaction failed: rasterizer produced no output for page ${pageNumber}.`);
      }
      const ppmBytes = fs.readFileSync(ppmPath);
      const header = parsePpmHeader(ppmBytes);
      if (!header) {
        throw new PdfPostprocessError(`PDF redaction failed: unreadable raster output for page ${pageNumber}.`);
      }
      assertInputPixels(header.width, header.height);

      const rgbPixels = Buffer.from(ppmBytes.subarray(header.dataOffset, header.dataOffset + header.width * header.height * 3));
      const pixelBoxes = (rectsByPage.get(pageNumber) ?? []).map((r) => userRectToPixelBox(r, frame, header.width, header.height));
      const pngBuffer = await encodeRasterRedactedPng({
        rgbPixels,
        width: header.width,
        height: header.height,
        dpi: opts.dpi,
        pixelBoxes,
        color: opts.color,
        overlayText: opts.overlayText,
      });

      const embeddedPng = await pdfDoc.embedPng(pngBuffer);
      const disp = displayedSizePoints(frame);
      pdfDoc.removePage(pageNumber - 1);
      const cleanPage = pdfDoc.insertPage(pageNumber - 1, [disp.width, disp.height]);
      cleanPage.drawImage(embeddedPng, { x: 0, y: 0, width: disp.width, height: disp.height });
    }
  } finally {
    cleanupWorkerSandboxDir(sandboxDir);
  }
}

async function rewriteViaQpdf(pdfBytes: Buffer, signal?: AbortSignal): Promise<Buffer> {
  return withQpdfDocument(pdfBytes, (workspace) =>
    runQpdfToBuffer(workspace, {
      args: (output) => [...QPDF_COMPACT_OUTPUT_ARGS, workspace.inputPath, output],
      action: 'Redaction',
      signal,
    })
  );
}

function isAllowedOverlayWord(wordText: string, overlayText: string | undefined): boolean {
  if (!overlayText) return false;
  const trimmedOverlay = overlayText.trim();
  const trimmedWord = wordText.trim();
  if (trimmedOverlay.length === 0 || trimmedWord.length === 0) return false;
  return trimmedOverlay.split(/\s+/).includes(trimmedWord);
}

async function findLeakingPages(params: {
  rewrittenPdf: Buffer;
  affectedPages: readonly number[];
  explicitRectsByPage: ReadonlyMap<number, readonly PdfRedactionRect[]>;
  opts: ValidatedPdfRedactOptions;
  signal?: AbortSignal;
}): Promise<number[]> {
  const { rewrittenPdf, affectedPages, explicitRectsByPage, opts, signal } = params;
  if (affectedPages.length === 0) return [];

  const postFrames = await readPdfPageFrames(rewrittenPdf);
  const textJob = await runPdfTextJob(
    rewrittenPdf,
    {
      geometry: affectedPages,
      densityThreshold: 1,
    },
    signal
  );

  const leaking = new Set<number>();
  const analysisByPage = new Map(textJob.analyses.map((a) => [a.pageNumber, a.text]));

  for (const pageNumber of affectedPages) {
    const geo = textJob.geometry.get(pageNumber);
    const frame = postFrames[pageNumber - 1];
    if (opts.patterns.length > 0 || opts.preset !== undefined) {
      const pageText = analysisByPage.get(pageNumber) ?? '';
      if (findPatternMatchesInText(pageText, opts.patterns, opts.preset, opts.caseSensitive).length > 0) {
        leaking.add(pageNumber);
        continue;
      }
      if (geo?.lineBlocks?.some((b) => findPatternMatchesInText(b.text, opts.patterns, opts.preset, opts.caseSensitive).length > 0)) {
        leaking.add(pageNumber);
        continue;
      }
    }

    const regionRects = explicitRectsByPage.get(pageNumber) ?? [];
    if (regionRects.length > 0 && geo?.lineBlocks && frame) {
      const fallbackSize = displayedSizePoints(frame);
      const pageMetric = {
        frame,
        dpi: 72,
        widthPx: geo.imageWidth ?? fallbackSize.width,
        heightPx: geo.imageHeight ?? fallbackSize.height,
      };
      for (const block of geo.lineBlocks) {
        for (const word of block.words) {
          if (isAllowedOverlayWord(word.text, opts.overlayText)) continue;
          const user = pxToPdfUserSpace(word.bbox, pageMetric);
          const wordArea = Math.max(0.01, (user.x1 - user.x0) * (user.y1 - user.y0));
          const hits = regionRects.some((r) => {
            const ix = Math.max(0, Math.min(user.x1, r.x + r.width) - Math.max(user.x0, r.x));
            const iy = Math.max(0, Math.min(user.y1, r.y + r.height) - Math.max(user.y0, r.y));
            return (ix * iy) / wordArea >= VERIFY_OVERLAP_FRACTION;
          });
          if (hits) {
            leaking.add(pageNumber);
            break;
          }
        }
        if (leaking.has(pageNumber)) break;
      }
    }
  }
  return [...leaking].sort((a, b) => a - b);
}

/**
 * Permanently redacts sensitive regions, patterns, and/or PII categories from `pdfBuffer`,
 * returning a freshly rewritten PDF guaranteed to hold no surviving sensitive text.
 */
export async function redactPdf(
  pdfBuffer: Buffer,
  options: PdfRedactOptions,
  access?: PdfAccess,
  run?: PdfRedactRun
): Promise<Buffer> {
  if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length === 0) {
    throw new PdfPostprocessError('PDF buffer is empty.');
  }
  const opts = validatePdfRedactOptions(options);
  const plain = await openPdfForEditing(pdfBuffer, 'redact', access);
  const frames = await readPdfPageFrames(plain);
  const totalPages = frames.length;
  if (totalPages === 0) {
    throw new PdfPostprocessError('PDF redaction failed: document contains 0 pages.');
  }

  for (const r of opts.regions) {
    if (r.page > totalPages) {
      throw new UnsupportedOptionError(`Redaction region page ${r.page} exceeds document page count (${totalPages}).`);
    }
  }

  const targetPages = opts.pages
    ? parsePageRanges(opts.pages, totalPages)
    : Array.from({ length: totalPages }, (_, idx) => idx + 1);
  if (opts.pages && targetPages.length === 0) {
    throw new InvalidPageRangeError(`Page specification "${opts.pages}" selected no pages.`);
  }

  const patternRects = await collectPatternRedactionRects({
    plainPdf: plain,
    patterns: opts.patterns,
    preset: opts.preset,
    caseSensitive: opts.caseSensitive,
    pageFrames: frames,
    targetPages,
    signal: run?.signal,
  });

  const explicitRectsByPage = new Map<number, PdfRedactionRect[]>();
  const rectsByPage = new Map<number, PdfRedactionRect[]>();

  for (const r of opts.regions) {
    const list = explicitRectsByPage.get(r.page) ?? [];
    list.push({ x: r.x, y: r.y, width: r.width, height: r.height });
    explicitRectsByPage.set(r.page, list);
  }
  for (let p = 1; p <= totalPages; p++) {
    const combined = [...(explicitRectsByPage.get(p) ?? []), ...(patternRects.get(p) ?? [])];
    if (combined.length > 0) rectsByPage.set(p, combined);
  }

  const affectedPages = [...rectsByPage.keys()].sort((a, b) => a - b);

  let pdfDoc: PDFDocument;
  try {
    pdfDoc = await loadPdfDocument(plain);
  } catch (err) {
    if (err instanceof PdfPostprocessError) throw err;
    if (err instanceof PdfStructureError) throw new PdfPostprocessError(`PDF redaction failed: ${err.message}`);
    throw err;
  }

  const rasterPages: number[] = [];
  const budget = new InflateBudget();

  for (const pageNumber of affectedPages) {
    const pageRects = rectsByPage.get(pageNumber)!;
    if (opts.mode === 'rasterize') {
      rasterPages.push(pageNumber);
      continue;
    }

    const pdfPage = pdfDoc.getPages()[pageNumber - 1];
    const outcome = redactPageContentStream({
      pdfDoc,
      pageNode: pdfPage.node,
      pageRects,
      fillColor: opts.color,
      overlayText: opts.overlayText,
      budget,
    });
    if (outcome.outcome === 'escalate') {
      if (opts.mode === 'stream') {
        throw new PdfPostprocessError(`PDF redaction failed in stream mode on page ${pageNumber}: ${outcome.reason}`);
      }
      rasterPages.push(pageNumber);
      continue;
    }

    stripIntersectingAnnotations(pdfDoc, pdfPage.node, pageRects);
    const compressed = pdfDoc.context.flateStream(outcome.streamBytes);
    const streamRef = pdfDoc.context.register(compressed);
    pdfPage.node.set(PDFName.of('Contents'), streamRef);
  }

  if (rasterPages.length > 0) {
    await rasterizePagesIntoDoc({ sourcePdf: plain, pdfDoc, rasterPages, rectsByPage, frames, opts, signal: run?.signal });
  }
  if (opts.stripMetadata) {
    stripDocumentMetadata(pdfDoc);
  }

  const saved = Buffer.from(await pdfDoc.save({ useObjectStreams: false }));
  let finalPdf = await rewriteViaQpdf(saved, run?.signal);

  let leakingPages = await findLeakingPages({
    rewrittenPdf: finalPdf,
    affectedPages,
    explicitRectsByPage,
    opts,
    signal: run?.signal,
  });

  if (leakingPages.length > 0) {
    if (opts.mode !== 'auto') {
      throw new PdfPostprocessError(
        `PDF redaction verification failed on page(s) ${leakingPages.join(', ')}: sensitive text remained after redaction.`
      );
    }
    const alreadyRaster = new Set(rasterPages);
    const escalatePages = leakingPages.filter((p) => !alreadyRaster.has(p));
    if (escalatePages.length === 0) {
      throw new PdfPostprocessError(
        `PDF redaction verification failed on page(s) ${leakingPages.join(', ')}: sensitive text remained after rasterization.`
      );
    }

    const retryDoc = await loadPdfDocument(finalPdf);
    const retryFrames = await readPdfPageFrames(finalPdf);
    await rasterizePagesIntoDoc({
      sourcePdf: plain,
      pdfDoc: retryDoc,
      rasterPages: escalatePages,
      rectsByPage,
      frames: retryFrames,
      opts,
      signal: run?.signal,
    });
    if (opts.stripMetadata) {
      stripDocumentMetadata(retryDoc);
    }
    const resaved = Buffer.from(await retryDoc.save({ useObjectStreams: false }));
    finalPdf = await rewriteViaQpdf(resaved, run?.signal);

    leakingPages = await findLeakingPages({
      rewrittenPdf: finalPdf,
      affectedPages,
      explicitRectsByPage,
      opts,
      signal: run?.signal,
    });
    if (leakingPages.length > 0) {
      throw new PdfPostprocessError(
        `PDF redaction verification failed on page(s) ${leakingPages.join(', ')}: sensitive text remained.`
      );
    }
  }

  return finalPdf;
}
