import { OFFICE_STAGE, PAGE_LOOP_STAGE, sizedStageTimeoutMs, stageTimeoutMs } from '../lib/conversions/job-time';
import { pageLoopBudget, type PageLoopBudget } from './page-loop-budget';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ZipArchive } from '../lib/archive/zip-archive';
import {
  ConversionOptions, ConversionResult, ConversionFailedError, ArchiveEncryptionUnavailableError, ArchiveNotEncryptedError,
  UnsupportedOptionError, EngineUnavailableError, InvalidPageRangeError, isTypedRefusal, ComplexScriptRequiresNativeEngineError,
  MediaPackagingOptions, UnsupportedTargetError, RawDecodeError, UnsupportedRawCompressionError, InvalidRawSensorError,
  RawEngineRequiredError, PdfPasswordRequiredError, PayloadLimitError,
} from '../lib/types';
import { convertFile, convertImage } from '../lib/conversions';
import { wantsPngOptimiser, withOptimisedPng } from '../lib/conversions/png-optimise';
import { wordsPastEdgeOfOfficePdf } from './office-pdf-page-edge';
import { assertDrawingPackage, assertLegacyCompoundFileReadable, assertOfficeEmbeddedImagesWithinLimit, officeInputWithoutMacros } from './office-input-checks';
import { BIFF8_TARGET, asUnreadableDocument, convertBridgedTarget, convertMarkupPageImages, convertThroughInterchange, convertXlsTarget, interchangeFor, retryRefusedLegacyDocument, withEmbeddedWorkbookRetry, withFlatOdfEmbeddedObjectRetry, withLegacyOfficeRecovery, withMemoryRefusal, withMetafileFrame, withMetafileInk, withOfficePageChainLimits, withWordAnchoredLayoutRetry, type OfficeSuiteRouteDeps } from './office-suite-route';
import { writeEpsPages } from './postscript-page-limit';
import { RAW_CAMERA_FORMATS } from '../lib/conversions/raw-formats';
import { isMediaRoutePair } from '../lib/conversions/route-formats';
import {
  ARCHIVE_EXTRACT_FORMATS, ARCHIVE_TARGET_FORMATS, ENCODED_RASTER_TARGETS, FIXED_PAGE_SOURCES, HTML_TARGET, ILLUSTRATOR_FORMAT, POPPLER_IMAGE_FORMATS,
  POSTSCRIPT_TARGETS, PDF_SOURCE_FORMAT, RAW_PACKAGING_TARGETS, IN_PROCESS_RAW_SENSOR_FORMATS, SVG_FORMAT, isPdfChainTarget, isPdfSourceFormat, isSvgRouteSource,
} from './native-route-formats';
import { planNativeRoutes } from './native-route-plan';
import { FORMAT_REGISTRY } from '../lib/registry';
import { reportConversionWarning, withConversionWarnings } from '../lib/conversions/conversion-warnings';
import { findBrcmTrailer } from '../lib/conversions/raw-brcm';
import { isX3f } from '../lib/conversions/raw-x3f';
import { decodeRawInThread } from './raw-decode-host';
import { encode16BitTiff } from '../lib/conversions/raw-hdr';
import { isSvgPageTarget, officeMetafileRun, pageRasterRun, withSvgPageEncoder } from './svg-page-encoders';
import { isCalibreOnlyPair } from '../lib/conversions/calibre-ebook-targets';
import { isPandocPair } from '../lib/conversions/pandoc-pairs';
import { runWithImageFetchSession } from '../lib/conversions/html-image-fetch';
import { assertConversionOptionsObject } from '../lib/conversions/options-guard';
import { assertNotSpoofedFile, assertNotSpoofedFilePath } from '../lib/security/file-guard';
import { readSandboxOutput, readSandboxOutputFiles, readSandboxOutputIfPresent, sandboxOutputSize } from '../lib/security/sandbox-output';
import { boundPageImages, pageEntryName, pagesToDraw, resolvePageIntervals, safeOutputStem } from '../lib/conversions/page-range';
import { pagesOfIntervals, type PageInterval } from '../lib/conversions/page-intervals';
import {
  buildFfmpegArguments, buildHlsDashArguments, buildTwoPassArguments, isTwoPassRequested,
  probePackagingSource, probeHardwareAcceleration, resolveEffectiveMediaTarget, usesHardwareVideoEncoder, HardwareAccelerationCapabilities,
} from '../lib/conversions/media-ffmpeg-args';
import {
  probeMediaDuration,
  computeMediaTimeoutMs,
  computePackagingTimeoutMs,
  plannedRungCount,
  DEFAULT_MEDIA_TIER_MAX_MS,
  assertMediaImageFileWithinLimit, isEncodedImageMediaSource,
} from '../lib/conversions/media';
import { describeAudioProcessing, measureLoudnessStage } from '../lib/conversions/media-audio-run';
import { describeDroppedStreams } from '../lib/conversions/media-dropped-streams';
import { assertOutputWritten } from '../lib/conversions/media-empty-output';
import { runFfmpegClassified, runFfmpegTranscode } from '../lib/conversions/media-ffmpeg-run';
import { mediaReadDirs, openMediaInput } from '../lib/conversions/media-process';
import { runTwoPass, TWO_PASS_LOG_PREFIX, twoPassBudgetMs } from '../lib/conversions/media-two-pass';
import { resolvePdfAConformance } from '../lib/conversions/pdf-export-options';
import {
  libreOfficeSandboxPipeScope, rethrowSandboxUnavailable, SandboxedMemoryLimitError,
  SandboxedProcessError, SandboxedTimeoutError, SandboxedBufferLimitError,
} from './sandbox';
import { launchSandboxedBinary } from '../lib/security/sandbox-launcher';
import { convertPostScript, type PostScriptJob } from './postscript-render';
import { convertDjvu } from './djvu-render';
import { convertXps, type XpsJob } from './xps-render';
import { convertWithCalibre, retryRefusedEbookWithCalibre } from './ebook-calibre';
import { convertWithPandoc } from './pandoc-route';
import { convertSubtitle, isSubtitlePair } from './subtitle-route';
import { renderSvgAsPdf, svgTextOfSource } from './svg-render';
import { HTML_FORMAT, HTML_SOURCES, planTextPdfRoute } from './text-pdf-route';
import type { WorkerConversionResult, WorkerEngineOptions, WorkerVfsPayload } from './worker-types';
import { illustratorRouteFormat } from './illustrator-route';
import { createConversionResult, findOfficeOutput, getMimeType, handOffOutput, inProcessOutputPath, internalFallbackResult, preserveOutput, resolveInputContext, resolveOfficeInputContext, withPageNumbers, withSandboxDir, writeOutputSegments, readRawInputBuffer } from './worker-output';
import { DIRECT_RENDER_BATCH_PAGES, POPPLER_MAX_FILE_SIZE, POPPLER_MEMORY_LIMIT_MB, assertPdfBmpOutputWithinLimit, assertRasterOutputWithinLimit, ppmBatchPages, renderPngBatch, renderScratchPngBatch, resolvePdfRasterDpi, runBounded, runPdfinfo, runPdftoppm, selectsPages, splitIntoBatches, withPageRenderLanes, type PageBatch } from './poppler-ppm';
import { buildPdftotextArgs, popplerTextPages } from './poppler-text';
import { PDF_PASSWORD_REJECTED_MESSAGE, isPasswordHandlingUnavailable, isUnservedPasswordRequest, toPopplerDamageSignal, toPopplerOutputLimitError, toPopplerPasswordError, withDecryptedPdf } from './pdf-decrypt';
import { InputPixelLimitError } from '../lib/conversions/image-input-limits';
import { checkOpenedPdfRasterPageBudget } from '../lib/conversions/pdf-access';
import { PdfStructureError } from '../lib/conversions/pdf-document';
import { loadPdfLibDocument } from '../lib/conversions/pdf-lib-load';
import { inspectPdfEncryption } from '../lib/conversions/pdf-encryption';
import { sanitizeSvgDocument } from '../lib/security/svg-sanitizer';
import { normalizeSvgForRendering } from '../lib/conversions/svg-render-normalize';
import {
  RAW_DECODE_MAX_OUTPUT_BYTES, assertCompleteDecodedImage, assertDecodedRawWhole, assertRawSensorPixels, assertWithinPixelCap,
  developedRawPicture, readDecodedTiffLayout,
} from './raw-decoded-tiff';
import { dataCorruptedWarning, decoderWarningOffset, recordDecoderOutput } from './raw-decoder-report';
import {
  RAW_DECODE_DEFAULT_TIMEOUT_MS, RAW_DECODE_FLAGS, RAW_DECODE_MAX_TIMEOUT_MS, RAW_DECODE_MEMORY_LIMIT_MB, RAW_DECODE_UNRECOGNIZED_PATTERN, rawDecoderFor, decodeWithSnapshotFallback,
} from './raw-decode-settings';
import { ARCHIVE_SECURITY_LIMITS, SEVEN_ZIP_BINARY_CANDIDATES } from '../lib/conversions/archive';
import { sanitizeLeafFilename } from '../lib/conversions/archive-extraction-safety';
import { withExtractionNotes } from '../lib/conversions/archive-alternate-streams';
import { planNativeArchiveRoute, type NativeArchiveRoute } from '../lib/conversions/archive-stream-route';
import { extractSourceArchive } from './archive-source-extraction';
import { rarToTar, tarToBzip2, tarToGzip, tarToZip, zipToTar } from '../lib/conversions/archive-repack';
import { tarPlanFor } from '../lib/conversions/archive-single-stream';
import { writeDeflatedZipFile, type ZipFile } from '../lib/conversions/zip-writer';
import { sevenZipToTar, stageTarForSevenZip, streamToTar, type ArchiveSource, type StagedTar, type StreamedArchive } from '../lib/conversions/archive-stream';
import {
  SEVEN_ZIP_ASK_PASSWORD_SWITCH, MAX_ENCRYPTION_LISTING_BYTES, archiveFailureStderr, assertArchivePasswordSafe,
  assertListingShowsEncryption, assertEncryptedArchiveInputWithinLimits, assertZipPasswordSupported,
  sevenZipCreatePasswordInput, sevenZipEncryptionCheckInput, walkArchiveTreePaths,
} from '../lib/conversions/archive-password';
import { resolveArchiveCompressionLevel } from '../lib/conversions/archive-compression-level';
import { runWithDirectoryGrowthWatch } from './directory-growth-watch';
import { LIBREOFFICE_ADDRESS_SPACE_BYTES, LIBREOFFICE_MAX_FILE_SIZE, LIBREOFFICE_MEMORY_LIMIT_MB, LIBREOFFICE_POOL_ENGINE_NAME, LibreOfficePoolManager, LibreOfficePoolTimeoutError, libreOfficeDiskBudgetBytes, officeInputBytes, resolveLibreOfficeFilter, standaloneProfileArguments } from './libreoffice-pool';
import { BUILT_IN_ENGINE, engineAllowsRoute, type EngineId } from '../lib/conversions/engine-ids';

export { EngineUnavailableError, InvalidPageRangeError, ComplexScriptRequiresNativeEngineError, safeOutputStem };

export type { WorkerVfsPayload, WorkerEngineOptions, WorkerConversionResult } from './worker-types';

// Fixed standard locations for native CLI binaries (hardened against injection)
const BINARY_PATHS: Record<string, string[]> = {
  soffice: [...(process.env.SOFFICE_PATH ? [process.env.SOFFICE_PATH] : []), '/usr/bin/soffice', '/usr/local/bin/soffice', '/opt/homebrew/bin/soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice'],
  ffmpeg: [...(process.env.FFMPEG_PATH ? [process.env.FFMPEG_PATH] : []), '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg'],
  // Same names and order as the library (7zz first, then the p7zip names). 7zr reads 7z only, and the worker also needs zip, tar and rar, so it is not a candidate here.
  p7zip: [...(process.env.P7ZIP_PATH ? [process.env.P7ZIP_PATH] : []), ...SEVEN_ZIP_BINARY_CANDIDATES.filter((candidate) => !candidate.endsWith('/7zr'))],
  ffprobe: [...(process.env.FFPROBE_PATH ? [process.env.FFPROBE_PATH] : []), '/usr/bin/ffprobe', '/usr/local/bin/ffprobe', '/opt/homebrew/bin/ffprobe'],
  pdfinfo: [...(process.env.PDFINFO_PATH ? [process.env.PDFINFO_PATH] : []), '/usr/bin/pdfinfo', '/usr/local/bin/pdfinfo', '/opt/homebrew/bin/pdfinfo'],
  pdftoppm: [...(process.env.PDFTOPPM_PATH ? [process.env.PDFTOPPM_PATH] : []), '/usr/bin/pdftoppm', '/usr/local/bin/pdftoppm', '/opt/homebrew/bin/pdftoppm'],
  pdftocairo: [...(process.env.PDFTOCAIRO_PATH ? [process.env.PDFTOCAIRO_PATH] : []), '/usr/bin/pdftocairo', '/usr/local/bin/pdftocairo', '/opt/homebrew/bin/pdftocairo'],
  pdftotext: [...(process.env.PDFTOTEXT_PATH ? [process.env.PDFTOTEXT_PATH] : []), '/usr/bin/pdftotext', '/usr/local/bin/pdftotext', '/opt/homebrew/bin/pdftotext'],
  pdftops: [...(process.env.PDFTOPS_PATH ? [process.env.PDFTOPS_PATH] : []), '/usr/bin/pdftops', '/usr/local/bin/pdftops', '/opt/homebrew/bin/pdftops'],
  rsvgConvert: [...(process.env.RSVG_CONVERT_PATH ? [process.env.RSVG_CONVERT_PATH] : []), '/usr/bin/rsvg-convert', '/usr/local/bin/rsvg-convert', '/opt/homebrew/bin/rsvg-convert'],
  dcrawEmu: [...(process.env.DCRAW_EMU_PATH ? [process.env.DCRAW_EMU_PATH] : []), '/usr/bin/dcraw_emu', '/usr/local/bin/dcraw_emu', '/opt/homebrew/bin/dcraw_emu'],
  dcrawEmuHe: [...(process.env.DCRAW_EMU_HE_PATH ? [process.env.DCRAW_EMU_HE_PATH] : []), '/usr/local/bin/dcraw_emu_he', '/opt/libraw-he/bin/dcraw_emu'],
  ps2pdf: [...(process.env.PS2PDF_PATH ? [process.env.PS2PDF_PATH] : []), '/usr/bin/ps2pdf', '/usr/local/bin/ps2pdf', '/opt/homebrew/bin/ps2pdf'],
  gxps: [...(process.env.GXPS_PATH ? [process.env.GXPS_PATH] : []), '/usr/local/bin/gxps', '/usr/bin/gxps', '/opt/homebrew/bin/gxps'],
  ddjvu: [...(process.env.DDJVU_PATH ? [process.env.DDJVU_PATH] : []), '/usr/local/bin/ddjvu', '/usr/bin/ddjvu', '/opt/homebrew/bin/ddjvu'],
  ebookConvert: [...(process.env.EBOOK_CONVERT_PATH ? [process.env.EBOOK_CONVERT_PATH] : []), '/usr/bin/ebook-convert', '/usr/local/bin/ebook-convert', '/opt/homebrew/bin/ebook-convert'],
  pandoc: [...(process.env.PANDOC_PATH ? [process.env.PANDOC_PATH] : []), '/usr/local/bin/pandoc', '/usr/bin/pandoc', '/opt/homebrew/bin/pandoc'],
  tesseract: [...(process.env.TESSERACT_PATH ? [process.env.TESSERACT_PATH] : []), '/usr/bin/tesseract', '/usr/local/bin/tesseract', '/opt/homebrew/bin/tesseract'],
};

const SAFE_ALPHANUMERIC_REGEX = /^[a-zA-Z0-9.-]{1,16}$/;

function validateFormat(format: string): string {
  const sanitized = format.trim().toLowerCase();
  if (!SAFE_ALPHANUMERIC_REGEX.test(sanitized)) throw new Error(`Invalid format identifier: "${format}"`);
  return sanitized;
}

const BINARY_CACHE_TTL_MS = 60_000;
const SYSTEM_BINARY_PREFIXES = ['/usr/', '/opt/', '/bin/', '/Applications/'];
const resolvedBinaryCache = new Map<string, { resolved: string | null; expiresAt: number }>();

/** Clears cached native binary locations for dynamic environment overrides. */
export function resetNativeBinaryCache(): void { resolvedBinaryCache.clear(); }

function isCachedBinaryValid(resolved: string): boolean {
  return SYSTEM_BINARY_PREFIXES.some((prefix) => resolved.startsWith(prefix)) || fs.existsSync(resolved);
}

function resolveBinary(candidates: string[], envOverride?: string): string | null {
  const usable = (candidate: string): boolean => path.isAbsolute(candidate) && fs.existsSync(candidate);
  const now = Date.now();
  if (envOverride !== undefined && envOverride !== '' && envOverride !== 'undefined') {
    const overrideKey = `override\0${envOverride}`;
    const cached = resolvedBinaryCache.get(overrideKey);
    if (cached && cached.expiresAt > now && cached.resolved !== null && isCachedBinaryValid(cached.resolved)) return cached.resolved;
    const found = usable(envOverride) ? envOverride : null;
    if (found !== null) resolvedBinaryCache.set(overrideKey, { resolved: found, expiresAt: now + BINARY_CACHE_TTL_MS });
    else resolvedBinaryCache.delete(overrideKey);
    return found;
  }
  const cacheKey = `${candidates.join('|')}\0${process.env.PATH ?? ''}`;
  const cached = resolvedBinaryCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    if (cached.resolved === null) return null;
    if (isCachedBinaryValid(cached.resolved)) return cached.resolved;
  }
  const found = candidates.find(usable) ?? null;
  resolvedBinaryCache.set(cacheKey, { resolved: found, expiresAt: now + BINARY_CACHE_TTL_MS });
  return found;
}

/** Native CLIs a health check can ask about, keyed as in BINARY_PATHS. */
export type NativeBinaryName =
  | 'soffice' | 'ffmpeg' | 'ffprobe' | 'p7zip' | 'pdftoppm' | 'pdftotext' | 'tesseract'
  | 'ps2pdf' | 'gxps' | 'ddjvu' | 'rsvgConvert' | 'dcrawEmu' | 'dcrawEmuHe' | 'ebookConvert' | 'pandoc';

/** The environment variable that overrides each native CLI's location. */
const NATIVE_BINARY_ENV_VARS: Readonly<Record<NativeBinaryName, string>> = {
  soffice: 'SOFFICE_PATH', ffmpeg: 'FFMPEG_PATH', ffprobe: 'FFPROBE_PATH', p7zip: 'P7ZIP_PATH', pdftoppm: 'PDFTOPPM_PATH',
  pdftotext: 'PDFTOTEXT_PATH', tesseract: 'TESSERACT_PATH', ps2pdf: 'PS2PDF_PATH', gxps: 'GXPS_PATH', ddjvu: 'DDJVU_PATH',
  rsvgConvert: 'RSVG_CONVERT_PATH', dcrawEmu: 'DCRAW_EMU_PATH', dcrawEmuHe: 'DCRAW_EMU_HE_PATH', ebookConvert: 'EBOOK_CONVERT_PATH', pandoc: 'PANDOC_PATH',
};

/**
 * Where the worker finds a native CLI: the environment override when one is set, otherwise the
 * fixed install locations, or null. Reads the environment on every call and runs nothing.
 */
export function resolveNativeBinary(name: NativeBinaryName): string | null {
  return resolveBinary(BINARY_PATHS[name], process.env[NATIVE_BINARY_ENV_VARS[name]]);
}

/**
 * Checks availability of native conversion engines in the execution environment.
 */
export function probeNativeEngines(): {
  soffice: boolean;
  ffmpeg: boolean;
  p7zip: boolean;
  pdftoppm: boolean;
  pdftotext: boolean;
  tesseract: boolean;
  dcrawEmu: boolean;
  ebookConvert: boolean;
  hardwareAcceleration?: HardwareAccelerationCapabilities;
} {
  const ffmpegPath = resolveBinary(BINARY_PATHS.ffmpeg, process.env.FFMPEG_PATH);
  return {
    soffice: resolveBinary(BINARY_PATHS.soffice, process.env.SOFFICE_PATH) !== null,
    ffmpeg: ffmpegPath !== null,
    p7zip: resolveBinary(BINARY_PATHS.p7zip, process.env.P7ZIP_PATH) !== null,
    pdftoppm: resolveBinary(BINARY_PATHS.pdftoppm, process.env.PDFTOPPM_PATH) !== null,
    pdftotext: resolveBinary(BINARY_PATHS.pdftotext, process.env.PDFTOTEXT_PATH) !== null,
    tesseract: resolveBinary(BINARY_PATHS.tesseract, process.env.TESSERACT_PATH) !== null,
    dcrawEmu: resolveBinary(BINARY_PATHS.dcrawEmu, process.env.DCRAW_EMU_PATH) !== null,
    ebookConvert: resolveBinary(BINARY_PATHS.ebookConvert, process.env.EBOOK_CONVERT_PATH) !== null,
    hardwareAcceleration: probeHardwareAcceleration(ffmpegPath),
  };
}

/**
 * Shared pool of pre-warmed LibreOffice worker slots.
 */
const sofficeResolvedPath = resolveBinary(BINARY_PATHS.soffice, process.env.SOFFICE_PATH);
export const libreOfficePool = new LibreOfficePoolManager({
  sofficePath: sofficeResolvedPath,
  enabled: sofficeResolvedPath !== null,
});

export function getLibreOfficePool(): LibreOfficePoolManager {
  return libreOfficePool;
}

/**
 * Asserts fail-closed that magic bytes match declared format using zero-heap header sniffing.
 */
export function assertNotSpoofedFileVfs(
  input: Buffer | Uint8Array | WorkerVfsPayload,
  declaredExt: string,
  filename?: string
): void {
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    assertNotSpoofedFile(input, declaredExt, filename);
    return;
  }
  if (typeof input === 'object' && input !== null) {
    if (input.inputBuffer !== undefined) {
      assertNotSpoofedFile(input.inputBuffer, declaredExt, filename);
      return;
    }
    if (input.inputPath) {
      assertNotSpoofedFilePath(input.inputPath, declaredExt, filename);
      return;
    }
  }
  throw new Error('VFS payload contains no valid inputBuffer or inputPath to verify. Operation failed closed.');
}

/**
 * Converts an Office document using headless LibreOffice in an isolated sandbox. Runs in a pre-warmed pool slot when enabled
 * (own profile, recycled every N jobs), failing closed without unpooled fallback; standalone sandbox runs only when disabled or keeping Excel objects.
 */
async function runHeadlessOffice(
  input: Buffer | WorkerVfsPayload,
  sourceFormat: string,
  targetFormat: string,
  options: WorkerEngineOptions = {},
  originalFilename = 'file'
): Promise<WorkerConversionResult | null> {
  const src = validateFormat(sourceFormat);
  const tgt = validateFormat(targetFormat);
  const filterSpec = resolveLibreOfficeFilter(tgt, src, options);
  const sofficeBin = resolveBinary(BINARY_PATHS.soffice, process.env.SOFFICE_PATH);
  if (!sofficeBin) {
    libreOfficePool.setSofficePath(null);
    if (options.throwOnUnavailable) {
      throw new EngineUnavailableError('soffice', 'LibreOffice binary is not installed or not in PATH');
    }
    return null;
  }

  assertLegacyCompoundFileReadable(input, src);
  // Every run of the office suite, whichever route asks for it, opens the package without its macros.
  input = await officeInputWithoutMacros(input);
  await assertOfficeEmbeddedImagesWithinLimit(input).catch((err: unknown) => { throw asUnreadableDocument(err, src); });
  libreOfficePool.setSofficePath(sofficeBin);

  if (libreOfficePool.isEnabled() && !options.keepEmbeddedExcelObjects && !options.allowFlatOdfEmbeddedObjects) {
    try {
      return await libreOfficePool.convert(input, src, tgt, options, originalFilename);
    } catch (poolErr) {
      rethrowSandboxUnavailable(poolErr);
      if (options.signal?.aborted || poolErr instanceof SandboxedMemoryLimitError || poolErr instanceof SandboxedTimeoutError) {
        throw poolErr;
      }
      if (poolErr instanceof LibreOfficePoolTimeoutError) {
        if (options.throwOnUnavailable) throw new EngineUnavailableError(LIBREOFFICE_POOL_ENGINE_NAME, poolErr.message);
        return null;
      }
      if (options.throwOnUnavailable) throw poolErr;
      return null;
    }
  }

  const baseName = safeOutputStem(originalFilename);
  const startTime = Date.now();

  try {
    return await withSandboxDir('easyconvert-office-', async (tempDir) => {
      const { inputPath } = resolveOfficeInputContext(input, src, tempDir);
      const timeout = sizedStageTimeoutMs(options, officeInputBytes(inputPath), OFFICE_STAGE);
      const maxBuffer = Math.min(options.maxBufferBytes || 100 * 1024 * 1024, 500 * 1024 * 1024);
      const diskLimit = libreOfficeDiskBudgetBytes(officeInputBytes(inputPath)), pipeScope = libreOfficeSandboxPipeScope(tempDir);
      await runWithDirectoryGrowthWatch(
        { root: tempDir, limits: { maxBytes: diskLimit, maxEntries: ARCHIVE_SECURITY_LIMITS.MAX_FILES }, label: 'LibreOffice', callerSignal: options.signal },
        (watchSignal) =>
          launchSandboxedBinary(
            sofficeBin,
            ['--headless', '--norestore', '--nofirststartwizard', '--nologo', ...standaloneProfileArguments(tempDir, options, src, inputPath), '--convert-to', filterSpec, '--outdir', tempDir, inputPath],
            {
              cwd: tempDir, workDir: tempDir, readDirs: [fs.realpathSync(inputPath), ...pipeScope.readDirs],
              timeoutMs: timeout, maxBuffer, maxFileSize: LIBREOFFICE_MAX_FILE_SIZE, memoryLimitMb: LIBREOFFICE_MEMORY_LIMIT_MB,
              rlimits: { asBytes: LIBREOFFICE_ADDRESS_SPACE_BYTES }, env: { HOME: tempDir, SAL_USE_VCLPLUGIN: 'svp', ...pipeScope.env },
              networkIsolated: true, signal: watchSignal, expectedOutputBytes: 0, autoStart: false,
            }
          )
      );
      const tempOutputPath = findOfficeOutput(tempDir);
      if (tempOutputPath === undefined) throw new Error(`LibreOffice execution completed without producing expected output file for target format "${tgt}"`);
      const vfsPayload = Buffer.isBuffer(input) ? undefined : input;
      const persistedPath = preserveOutput(tempOutputPath, tgt, options, vfsPayload);
      return createConversionResult(
        persistedPath,
        tgt,
        baseName,
        'native-soffice',
        Date.now() - startTime
      );
    });
  } catch (err) {
    if (options.throwOnUnavailable) {
      throw err;
    }
    // A missing sandbox is not a missing tool: it is never reported as "nothing converted".
    rethrowSandboxUnavailable(err);
    return null;
  }
}
export const convertWithHeadlessOffice = withMemoryRefusal(withMetafileInk(withMetafileFrame(withLegacyOfficeRecovery(withFlatOdfEmbeddedObjectRetry(withEmbeddedWorkbookRetry(withWordAnchoredLayoutRetry(runHeadlessOffice))))), () => resolveBinary(BINARY_PATHS.pdftoppm, process.env.PDFTOPPM_PATH), discardPersistedOutput));

/**
 * Transcodes media using native FFmpeg with strict argument boundaries.
 */
export async function convertWithNativeFfmpeg(
  input: Buffer | WorkerVfsPayload,
  sourceFormat: string,
  targetFormat: string,
  options: WorkerEngineOptions = {},
  originalFilename = 'file'
): Promise<WorkerConversionResult | null> {
  const src = validateFormat(sourceFormat);
  const tgt = validateFormat(targetFormat);
  const ffmpegBin = resolveBinary(BINARY_PATHS.ffmpeg, process.env.FFMPEG_PATH);
  if (!ffmpegBin) {
    if (options.throwOnUnavailable) {
      throw new EngineUnavailableError('ffmpeg', 'FFmpeg binary is not installed or not in PATH');
    }
    return null;
  }

  const baseName = safeOutputStem(originalFilename);
  const startTime = Date.now();

  try {
    return await withSandboxDir('easyconvert-ffmpeg-', async (tempDir) => {
      const { inputPath } = resolveInputContext(input, src, tempDir);
      if (isEncodedImageMediaSource(src)) await assertMediaImageFileWithinLimit(inputPath);
      const media = openMediaInput(inputPath, src);
      const effectiveTgt = resolveEffectiveMediaTarget(tgt, options);
      const tempOutputPath = path.join(tempDir, `output.${effectiveTgt}`);

      const durationSeconds = await probeMediaDuration(media, options, ffmpegBin, options.signal);
      const timeout = computeMediaTimeoutMs(durationSeconds, stageTimeoutMs(options, DEFAULT_MEDIA_TIER_MAX_MS));
      const maxBuffer = Math.min(options.maxBufferBytes || 200 * 1024 * 1024, 500 * 1024 * 1024);
      if (options.thumbnail?.at && options.thumbnail.at.length > 1) {
        const parts: { filename: string; buffer: Buffer }[] = [];
        let firstValidOutputPath: string | undefined;
        for (let i = 0; i < options.thumbnail.at.length; i++) {
          const ts = options.thumbnail.at[i];
          const partOut = path.join(tempDir, `output_${i}.${effectiveTgt}`);
          const partArgs = await buildFfmpegArguments(media, partOut, effectiveTgt, options, ffmpegBin, ts);
          await runFfmpegClassified(ffmpegBin, partArgs, { cwd: tempDir, workDir: tempDir, readDirs: [inputPath], timeoutMs: timeout, maxBuffer, signal: options.signal });
          const partBytes = readSandboxOutputIfPresent(partOut);
          if (partBytes !== null && partBytes.length > 0) {
            firstValidOutputPath ??= partOut;
            parts.push({ filename: `${baseName}_thumb_${i + 1}.${effectiveTgt}`, buffer: partBytes });
          }
        }
        if (parts.length === 0 || !firstValidOutputPath) {
          throw new ConversionFailedError('FFmpeg thumbnail extraction produced no frames for the requested timestamps.');
        }
        const firstPersisted = preserveOutput(firstValidOutputPath, effectiveTgt, options, Buffer.isBuffer(input) ? undefined : input);
        const res = createConversionResult(firstPersisted, effectiveTgt, baseName, 'native-ffmpeg', Date.now() - startTime);
        res.parts = parts;
        return res;
      }

      const isPackaging = Boolean(options.packaging) || tgt === 'hls' || tgt === 'dash';
      if (isPackaging) {
        const packaging: MediaPackagingOptions = options.packaging || {
          format: (tgt === 'dash' ? 'dash' : 'hls'),
        };
        const outputDir = path.join(tempDir, 'packaged');
        fs.mkdirSync(outputDir, { recursive: true });

        const source = await probePackagingSource(media, ffmpegBin);
        const args = await buildHlsDashArguments(media, outputDir, packaging, ffmpegBin, source);
        await runFfmpegClassified(ffmpegBin, args, {
          cwd: outputDir, workDir: tempDir, readDirs: [inputPath],
          timeoutMs: computePackagingTimeoutMs(
            source.geometry.durationSec,
            plannedRungCount(packaging, source),
            stageTimeoutMs(options, DEFAULT_MEDIA_TIER_MAX_MS)
          ),
          maxBuffer,
          signal: options.signal,
        });

        const outputFiles = fs.readdirSync(outputDir);
        if (outputFiles.length === 0) {
          throw new Error(`FFmpeg packaging failed: no files produced in ${outputDir}`);
        }

        const parts: { filename: string; buffer: Buffer }[] = [];
        for (const file of readSandboxOutputFiles(outputDir, outputFiles)) {
          parts.push({ filename: file.name, buffer: file.bytes });
        }

        const tempZipPath = path.join(tempDir, 'packaged-output.zip');
        await writeDeflatedZipFile(tempZipPath, parts.map((part) => ({ name: part.filename, data: part.buffer })));

        const vfsPayload = Buffer.isBuffer(input) ? undefined : input;
        const persistedPath = preserveOutput(tempZipPath, 'zip', options, vfsPayload);

        const res = createConversionResult(
          persistedPath,
          'zip',
          `${baseName}-${packaging.format}`,
          'native-ffmpeg',
          Date.now() - startTime
        );
        res.parts = parts;
        return res;
      }

      const runFfmpegWith = (ffmpegArgs: string[], limitMs: number) =>
        runFfmpegTranscode(ffmpegBin, ffmpegArgs, { cwd: tempDir, workDir: tempDir, readDirs: mediaReadDirs(inputPath, options), timeoutMs: limitMs, maxBuffer, signal: options.signal });
      const runTranscode = (ffmpegArgs: string[]) => runFfmpegWith(ffmpegArgs, timeout);
      // A loudness request measures first (cheap: audio only), so the encode applies real numbers.
      const loudnessStage = await measureLoudnessStage({ input: media, tgt, options, ffmpegBin, run: runTranscode });

      if (isTwoPassRequested(options)) {
        // The pass logs go to the job's sandbox directory (the working directory), which is removed with it.
        const passes = await buildTwoPassArguments(media, tempOutputPath, effectiveTgt, options, ffmpegBin, TWO_PASS_LOG_PREFIX, loudnessStage);
        await runTwoPass(passes, twoPassBudgetMs(timeout), runFfmpegWith);
      } else {
        const args = await buildFfmpegArguments(media, tempOutputPath, effectiveTgt, options, ffmpegBin, undefined, loudnessStage);
        try {
          await runTranscode(args);
        } catch (err) {
          // A hardware encoder that passed the capability probe can still fail at runtime (device lost,
          // driver error). Retry exactly once in software; a failed retry reports the original error,
          // and a cancelled job is never retried.
          const hardwareEncoderFailed = err instanceof SandboxedProcessError && usesHardwareVideoEncoder(args);
          if (!hardwareEncoderFailed || options.signal?.aborted) {
            throw err;
          }
          const softwareArgs = await buildFfmpegArguments(
            media, tempOutputPath, effectiveTgt, { ...options, disableHwaccel: true }, ffmpegBin, undefined, loudnessStage
          );
          try {
            await runTranscode(softwareArgs);
          } catch {
            throw err;
          }
        }
      }

      await assertOutputWritten(tempOutputPath, media, ffmpegBin, effectiveTgt, Boolean(options.thumbnail));

      const vfsPayload = Buffer.isBuffer(input) ? undefined : input;
      const persistedPath = await handOffOutput(tempOutputPath, effectiveTgt, options, vfsPayload);

      const transcoded = createConversionResult(
        persistedPath,
        effectiveTgt,
        baseName,
        'native-ffmpeg',
        Date.now() - startTime
      );
      transcoded.metadata = {
        ...describeAudioProcessing(options, ffmpegBin, loudnessStage),
        ...(await describeDroppedStreams(media, effectiveTgt, options, ffmpegBin)),
      };
      return transcoded;
    });
  } catch (err) {
    if (err instanceof SandboxedProcessError && err.constructor === SandboxedProcessError) {
      throw new ConversionFailedError(`Native FFmpeg transcoding failed for ${src} -> ${resolveEffectiveMediaTarget(tgt, options)}: FFmpeg exited with status ${err.exitCode}.`);
    }
    if (err instanceof InputPixelLimitError || err instanceof ConversionFailedError || options.throwOnUnavailable) {
      throw err;
    }
    // A missing sandbox is not a missing tool: it is never reported as "nothing converted".
    rethrowSandboxUnavailable(err);
    return null;
  }
}

function get7zArchiveType(format: string): string | null {
  switch (format.toLowerCase()) {
    case '7z':
      return '7z';
    case 'zip':
      return 'zip';
    case 'tar':
      return 'tar';
    case 'gz':
    case 'gzip':
    case 'tgz':
    case 'tar.gz':
      return 'gzip';
    case 'bz2':
    case 'bzip2':
    case 'tbz2':
    case 'tar.bz2':
      return 'bzip2';
    case 'xz':
    case 'txz':
    case 'tar.xz':
      return 'xz';
    default:
      return null;
  }
}

interface Package7zArchiveParams {
  p7zBin: string;
  tgt: string;
  extractDir: string;
  tempDir: string;
  tempOutputPath: string;
  timeout: number;
  maxBuffer: number;
  options?: WorkerEngineOptions;
  /** Validated level, passed to 7-Zip as `-mx`. */
  compressionLevel: number;
}

/**
 * Lists the password-protected archive just written, without its password, and throws
 * ArchiveNotEncryptedError unless it is encrypted: a 7-Zip that ignores its prompt exits 0 with
 * a plaintext archive.
 */
async function assertCreatedArchiveEncrypted(
  p7zBin: string,
  archivePath: string,
  format: 'zip' | '7z',
  limits: { cwd: string; timeoutMs: number; signal?: AbortSignal }
): Promise<void> {
  let outcome: { listing?: string; failureOutput?: string };
  try {
    const result = await launchSandboxedBinary(p7zBin, ['l', '-slt', archivePath], {
      cwd: limits.cwd, workDir: limits.cwd, readDirs: [archivePath],
      timeoutMs: limits.timeoutMs,
      maxBuffer: MAX_ENCRYPTION_LISTING_BYTES,
      networkIsolated: true,
      stdin: sevenZipEncryptionCheckInput(),
      signal: limits.signal,
      expectedOutputBytes: 4096, autoStart: false,
    });
    outcome = { listing: result.stdout.toString('utf-8') };
  } catch (err) {
    rethrowSandboxUnavailable(err);
    outcome = { failureOutput: archiveFailureStderr(err) };
  }
  assertListingShowsEncryption(format, outcome);
}

async function package7zArchive(params: Package7zArchiveParams): Promise<string | null> {
  const { p7zBin, tgt, extractDir, tempDir, tempOutputPath, timeout, maxBuffer, options, compressionLevel } = params;
  const levelArgs = [`-mx=${compressionLevel}`];
  const tarPlan = tarPlanFor(tgt, extractDir);
  if (options?.password && tgt !== 'zip' && tgt !== '7z') {
    throw new UnsupportedOptionError(`Target archive format '${tgt}' does not support password encryption.`);
  }

  if (tarPlan) {
    const tarPath = path.join(tempDir, 'archive.tar');
    await launchSandboxedBinary(p7zBin, ['a', '-y', '-ttar', tarPath, '.'], {
      cwd: extractDir, workDir: tempDir, timeoutMs: timeout, maxBuffer, networkIsolated: true,
      signal: options?.signal, expectedOutputBytes: 0, autoStart: false,
    });
    await launchSandboxedBinary(p7zBin, ['a', '-y', tarPlan.codecSwitch, ...levelArgs, tempOutputPath, tarPath], {
      cwd: tempDir, workDir: tempDir, timeoutMs: timeout, maxBuffer, networkIsolated: true,
      signal: options?.signal, expectedOutputBytes: 0, autoStart: false,
    });
    return tarPlan.outputFormat;
  }

  const archiveType = get7zArchiveType(tgt);
  if (!archiveType) return null;

  if (options?.password && (tgt === 'zip' || tgt === '7z')) {
    assertEncryptedArchiveInputWithinLimits(walkArchiveTreePaths(extractDir));
  }
  const pwArgs: string[] = [];
  if (options?.password) {
    if (tgt === '7z') {
      pwArgs.push('-mhe=on', SEVEN_ZIP_ASK_PASSWORD_SWITCH);
    } else if (tgt === 'zip') {
      pwArgs.push('-mem=AES256', SEVEN_ZIP_ASK_PASSWORD_SWITCH);
    }
  }
  const pwInput =
    options?.password && (tgt === 'zip' || tgt === '7z')
      ? sevenZipCreatePasswordInput(options.password)
      : undefined;

  await launchSandboxedBinary(p7zBin, ['a', '-y', `-t${archiveType}`, ...(tgt === 'tar' ? [] : levelArgs), ...pwArgs, tempOutputPath, '.'], {
    cwd: extractDir, workDir: tempDir,
    timeoutMs: timeout,
    maxBuffer,
    networkIsolated: true,
    stdin: pwInput,
    signal: options?.signal,
    expectedOutputBytes: 0, autoStart: false,
  });
  if (options?.password && (tgt === 'zip' || tgt === '7z')) {
    await assertCreatedArchiveEncrypted(p7zBin, tempOutputPath, tgt, {
      cwd: tempDir,
      timeoutMs: timeout,
      signal: options.signal,
    });
  }
  return tgt;
}

/** Turns a failed `7z a` run into a typed error; other failures (timeouts, aborts) keep their own type. */
function toPackagingFailure(err: unknown, targetFormat: string): unknown {
  if (err instanceof SandboxedProcessError) {
    return new ConversionFailedError(
      `7-Zip failed to create the ${targetFormat} archive (exit code ${err.exitCode ?? 'unknown'}).`
    );
  }
  return err;
}

/** 7-Zip opens a Z stream by its `.z` name; it does not know `.tz`, the registry name of a tar compressed with compress. */
const SEVEN_ZIP_INPUT_EXTENSION: ReadonlyMap<string, string> = new Map([['tz', 'z']]);

/**
 * The result of a streamed conversion. The dispatcher keeps an output on disk only for a payload that already lives on
 * disk, a zero-heap request or a requested output path; any other caller gets the bytes back in memory, so a Buffer
 * conversion writes no output file only to read it back and delete it.
 */
function streamedArchiveResult(
  streamed: StreamedArchive,
  context: { tgt: string; baseName: string; options: WorkerEngineOptions; vfsPayload?: WorkerVfsPayload; startTime: number }
): WorkerConversionResult {
  const { tgt, baseName, options, vfsPayload, startTime } = context;
  const wantsFile = vfsPayload !== undefined || Boolean(options.zeroHeap) || Boolean((options as { outputPath?: string }).outputPath);
  if (wantsFile) {
    const persistedPath = writeOutputSegments(streamed.segments, tgt, options, vfsPayload);
    return createConversionResult(persistedPath, tgt, baseName, 'native-7z', Date.now() - startTime);
  }
  const buffer = streamed.segments.length === 1 ? Buffer.from(streamed.segments[0].buffer, streamed.segments[0].byteOffset, streamed.segments[0].byteLength) : Buffer.concat(streamed.segments);
  return {
    mimeType: getMimeType(tgt),
    filename: `${baseName}.${tgt}`,
    size: buffer.length,
    buffer,
    engineUsed: 'native-7z',
    executionTimeMs: Date.now() - startTime,
  };
}

/** The archive a conversion reads, as the streaming routes take it: in memory, or a file left where it is. */
function archiveSourceOf(input: Buffer | WorkerVfsPayload): ArchiveSource {
  if (Buffer.isBuffer(input)) return { buffer: input };
  if (input.inputBuffer) return { buffer: input.inputBuffer };
  if (input.inputPath && fs.existsSync(input.inputPath)) return { filePath: input.inputPath };
  throw new Error('Worker conversion received invalid input payload: neither inputPath nor inputBuffer provided');
}

/** Runs a streaming route; null hands the request to the general pipeline (see archive-stream.ts). */
async function runStreamingRoute(
  route: Exclude<NativeArchiveRoute, { kind: 'tar-to-seven-zip' }>,
  params: {
    p7zBin: string;
    input: Buffer | WorkerVfsPayload;
    originalFilename: string;
    timeout: number;
    options: WorkerEngineOptions;
    compressionLevel: number;
  }
): Promise<StreamedArchive | null> {
  const common = {
    p7zBin: params.p7zBin,
    source: archiveSourceOf(params.input),
    originalFilename: params.originalFilename,
    timeoutMs: params.timeout,
    skipLinks: params.options.skipLinks,
    collisionPolicy: params.options.collisionPolicy,
    signal: params.options.signal,
  };
  const packing = { ...common, compressionLevel: params.compressionLevel };
  switch (route.kind) {
    case 'stream-to-tar':
      return streamToTar({ ...common, compressor: route.source.compressor });
    case 'seven-zip-to-tar':
      return sevenZipToTar(common);
    case 'zip-to-tar':
      return zipToTar(common);
    case 'rar-to-tar':
      return rarToTar(common);
    case 'tar-to-zip':
      return tarToZip(packing);
    case 'tar-to-gzip':
      return tarToGzip(packing);
    case 'tar-to-bzip2':
      return tarToBzip2(packing);
  }
}

/**
 * Converts or extracts archives using the native 7-Zip CLI engine.
 */
export async function convertWithNative7z(
  input: Buffer | WorkerVfsPayload,
  sourceFormat: string,
  targetFormat: string,
  options: WorkerEngineOptions = {},
  originalFilename = 'file'
): Promise<WorkerConversionResult | null> {
  const src = validateFormat(sourceFormat);
  const tgt = validateFormat(targetFormat);
  assertArchivePasswordSafe(options.password);
  // Refused before any tool runs; the pack steps read the same validated value.
  const compressionLevel = resolveArchiveCompressionLevel(options.compressionLevel);

  if (options.password && tgt !== 'zip' && tgt !== '7z') {
    throw new UnsupportedOptionError(`Target archive format '${tgt}' does not support password encryption.`);
  }
  if (tgt === 'zip') assertZipPasswordSupported(options.password);

  // Stock 7-Zip builds cannot open or create Zstandard streams; the in-process zstd engine owns them.
  if (src.includes('zst') || tgt.includes('zst')) {
    return null;
  }

  const p7zBin = resolveBinary(BINARY_PATHS.p7zip, process.env.P7ZIP_PATH);
  if (!p7zBin) {
    if (options.password) {
      throw new ArchiveEncryptionUnavailableError(
        'Archive encryption is unavailable: native 7z binary is required for encrypted archives.'
      );
    }
    if (options.throwOnUnavailable) {
      throw new EngineUnavailableError('7z', '7-Zip binary is not installed or not in PATH');
    }
    return null;
  }

  const baseName = safeOutputStem(originalFilename);
  const startTime = Date.now();
  const timeout = Math.min(stageTimeoutMs(options, 60000), 180000);
  const maxBuffer = Math.min(options.maxBufferBytes || 200 * 1024 * 1024, 500 * 1024 * 1024);
  const vfsPayload = Buffer.isBuffer(input) ? undefined : input;

  // The routing decision lives in planNativeArchiveRoute; a null plan is the general extract-then-pack pipeline.
  const route = planNativeArchiveRoute(src, tgt, options);
  if (route && route.kind !== 'tar-to-seven-zip') {
    const streamed = await runStreamingRoute(route, { p7zBin, input, originalFilename, timeout, options, compressionLevel });
    if (streamed) {
      const result = streamedArchiveResult(streamed, { tgt, baseName, options, vfsPayload, startTime });
      if (streamed.skippedLinks.length > 0) {
        result.skippedLinks = streamed.skippedLinks;
      }
      return result;
    }
  }

  // Failures are typed errors that propagate: a bad archive must never become a null that lets a
  // caller drop to another engine.
  return withSandboxDir('easyconvert-7z-', async (tempDir) => {
    // A tar headed for 7z is read and vetted in process and written once into the tree 7-Zip packs.
    const staged: StagedTar | null =
      route?.kind === 'tar-to-seven-zip'
        ? stageTarForSevenZip({
            source: archiveSourceOf(input),
            workDir: tempDir,
            skipLinks: options.skipLinks,
            collisionPolicy: options.collisionPolicy,
          })
        : null;

    let extractDir = path.join(tempDir, 'extracted');
    let entryCount: number;
    let skippedLinks: string[] = [];
    let alternateStreams = 0;
    let mayBeEmpty = false;
    if (staged) {
      extractDir = staged.stagingDir;
      entryCount = staged.entryCount;
      skippedLinks = staged.skippedLinks;
    } else {
      const inputExt = SEVEN_ZIP_INPUT_EXTENSION.get(src) ?? (src.includes('.') ? src.split('.').pop()! : src);
      const { inputPath } = resolveInputContext(input, inputExt, tempDir);
      fs.mkdirSync(extractDir, { recursive: true });

      // Step 1: Extract if source is an archive container, otherwise copy/place single file into extract directory
      if (ARCHIVE_EXTRACT_FORMATS.has(src)) {
        const extraction = await extractSourceArchive(
          {
            p7zBin,
            inputPath,
            extractDir,
            tempDir,
            timeout,
            maxBuffer,
            archiveName: originalFilename,
            options,
          },
          src
        );
        entryCount = extraction.entryCount;
        skippedLinks = extraction.skippedLinks;
        alternateStreams = extraction.alternateStreams;
        extractDir = extraction.root ?? extractDir;
        mayBeEmpty = extraction.mayBeEmpty === true;
      } else {
        // The caller-supplied name becomes a single path component inside the extraction root.
        const destPath = path.join(extractDir, sanitizeLeafFilename(originalFilename || `file.${src}`));
        fs.copyFileSync(inputPath, destPath);
        entryCount = 1;
      }
    }

    if (entryCount === 0 && !mayBeEmpty) {
      throw new ConversionFailedError('The archive contains no files to convert.');
    }

    const tempOutputPath = path.join(tempDir, `output.${tgt}`);
    let packagedFormat: string | null;
    try {
      packagedFormat = await package7zArchive({
        p7zBin,
        tgt,
        extractDir,
        tempDir,
        tempOutputPath,
        timeout,
        maxBuffer,
        options,
        compressionLevel,
      });
    } catch (err) {
      throw toPackagingFailure(err, tgt);
    } finally {
      // The staged directories keep the tar's modes while 7-Zip packs them; the sandbox removes them afterwards.
      staged?.release();
    }
    if (packagedFormat === null || sandboxOutputSize(tempOutputPath) === null) {
      throw new ConversionFailedError('7-Zip packaging failed to produce output archive');
    }

    const persistedPath = preserveOutput(tempOutputPath, packagedFormat, options, vfsPayload);

    return withExtractionNotes(createConversionResult(persistedPath, packagedFormat, baseName, 'native-7z', Date.now() - startTime), { skippedLinks, alternateStreams });
  });
}

/**
 * Counts the pages of a PDF. A password never reaches the pdfinfo command line: the document is
 * decrypted into a private copy under `tempDir` first (see `withDecryptedPdf`).
 */
export async function getPdfPageCount(
  inputPath: string,
  tempDir: string,
  timeoutMs: number,
  signal?: AbortSignal,
  inputBuffer?: Buffer,
  password?: string
): Promise<number> {
  return withDecryptedPdf({ inputPath, tempDir, password, timeoutMs, signal }, (readablePath) =>
    countPagesOfReadablePdf(readablePath, tempDir, timeoutMs, signal, readablePath === inputPath ? inputBuffer : undefined)
  );
}

/** Page count of a PDF that Poppler can open without a password. */
export async function countPagesOfReadablePdf(
  inputPath: string,
  tempDir: string,
  timeoutMs: number,
  signal?: AbortSignal,
  inputBuffer?: Buffer
): Promise<number> {
  const pdfinfoBin = resolveBinary(BINARY_PATHS.pdfinfo, process.env.PDFINFO_PATH);
  if (pdfinfoBin) {
    try {
      const res = await runPdfinfo(pdfinfoBin, [inputPath], {
        cwd: tempDir, workDir: tempDir, readDirs: [inputPath],
        timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
        memoryLimitMb: POPPLER_MEMORY_LIMIT_MB,
        maxFileSize: POPPLER_MAX_FILE_SIZE,
        networkIsolated: true,
        signal,
      });
      const match = res.stdout.toString('utf-8').match(/Pages:\s+(\d+)/i);
      if (match) {
        const pages = Number.parseInt(match[1], 10);
        if (pages > 0) return pages;
      }
    } catch (err) {
      rethrowSandboxUnavailable(err);
      const passwordError = toPopplerPasswordError(err);
      if (passwordError) {
        throw passwordError;
      }
      // Fall back to pdf-lib parsing if pdfinfo fails
    }
  }

  // Fallback via pdf-lib. A password was already applied through qpdf, so an encrypted buffer here is one nobody
  // opened: it is refused, never read with its encryption ignored.
  const buf = inputBuffer ?? fs.readFileSync(inputPath);
  try {
    if (inspectPdfEncryption(buf).encrypted) {
      throw new PdfPasswordRequiredError(PDF_PASSWORD_REJECTED_MESSAGE);
    }
    const pdfDoc = await loadPdfLibDocument(buf);
    const count = pdfDoc.getPageCount();
    if (count > 0) return count;
  } catch (err) {
    if (err instanceof PdfPasswordRequiredError || err instanceof PayloadLimitError) throw err;
    // Fall-through to the typed error
  }
  throw new PdfStructureError('Unable to determine PDF page count: invalid or corrupted PDF structure.');
}

/** Raster density of a PDF page image: the default and the range the API accepts. */
function buildPdftoppmArgs(
  tgt: string,
  options: WorkerEngineOptions,
  startPage: number,
  endPage: number,
  inputPath: string,
  prefix: string
): string[] {
  const dpi = resolvePdfRasterDpi(options);
  const args: string[] = ['-r', String(dpi)];

  if (tgt === 'png') {
    args.push('-png');
  } else if (tgt === 'jpg' || tgt === 'jpeg') {
    args.push('-jpeg');
  } else if (tgt === 'tiff' || tgt === 'tif') {
    args.push('-tiff');
  }

  args.push('-f', String(startPage), '-l', String(endPage), inputPath, prefix);
  return args;
}

async function convertPdfToTextWithPoppler(
  input: Buffer | WorkerVfsPayload,
  options: WorkerEngineOptions,
  originalFilename: string,
  startTime: number,
  timeout: number,
  maxBuffer: number
): Promise<WorkerConversionResult | null> {
  const pdftotextArgs = buildPdftotextArgs(options);
  const pdftotextBin = resolveBinary(BINARY_PATHS.pdftotext, process.env.PDFTOTEXT_PATH);
  if (!pdftotextBin) {
    if (options.throwOnUnavailable) {
      throw new EngineUnavailableError('pdftotext', 'pdftotext binary is not installed or not in PATH');
    }
    return null;
  }

  const baseName = safeOutputStem(originalFilename);
  try {
    return await withSandboxDir('easyconvert-poppler-txt-', async (tempDir) => {
      const { inputPath } = resolveInputContext(input, 'pdf', tempDir);
      const tempOutputPath = path.join(tempDir, 'output.txt');

      await withDecryptedPdf(
        { inputPath, tempDir, password: options.password, timeoutMs: timeout, signal: options.signal },
        async (readablePath) => {
          const pages = await popplerTextPages(options, () => countPagesOfReadablePdf(readablePath, tempDir, timeout, options.signal));
          try {
            const diskLimit = officeInputBytes(readablePath) * 2 + POPPLER_MAX_FILE_SIZE + 64 * 1024 * 1024;
            await runWithDirectoryGrowthWatch({ root: tempDir, limits: { maxBytes: diskLimit, maxEntries: ARCHIVE_SECURITY_LIMITS.MAX_FILES }, label: 'pdftotext', callerSignal: options.signal }, (watchSignal) =>
              launchSandboxedBinary(pdftotextBin, [...pdftotextArgs, ...pages.args, readablePath, tempOutputPath], {
                cwd: tempDir, workDir: tempDir, readDirs: [readablePath], timeoutMs: timeout, maxBuffer,
                memoryLimitMb: POPPLER_MEMORY_LIMIT_MB, maxFileSize: POPPLER_MAX_FILE_SIZE,
                networkIsolated: true, signal: watchSignal, expectedOutputBytes: 0,
              })
            );
          } catch (err) {
            throw toPopplerPasswordError(err) ?? toPopplerOutputLimitError(err) ?? toPopplerDamageSignal(err, options.inProcessFallback) ?? err;
          }
          if (sandboxOutputSize(tempOutputPath) !== null) pages.keepSelected(tempOutputPath);
        }
      );

      if (sandboxOutputSize(tempOutputPath) === null) {
        throw new Error(`pdftotext execution completed without producing expected output file "${tempOutputPath}"`);
      }

      const vfsPayload = Buffer.isBuffer(input) ? undefined : input;
      const persistedPath = preserveOutput(tempOutputPath, 'txt', options, vfsPayload);

      return createConversionResult(
        persistedPath,
        'txt',
        baseName,
        'native-poppler',
        Date.now() - startTime
      );
    });
  } catch (err) {
    if (options.throwOnUnavailable || err instanceof InvalidPageRangeError) {
      throw err;
    }
    // A missing sandbox is not a missing tool: it is never reported as "nothing converted".
    rethrowSandboxUnavailable(err);
    return null;
  }
}

/**
 * The pages a Poppler render draws, as intervals. Output of one file per page (page images, SVG, EPS) draws at most
 * `PAGE_IMAGE_MAX_PAGES` pages, selected or not, and a request for more is refused before any page is drawn. A single
 * PostScript file is not page images and is not counted.
 */
function resolveRequestedPages(options: WorkerEngineOptions, pageCount: number, oneFilePerPage: boolean): PageInterval[] {
  const selected = resolvePageIntervals(
    options.page,
    options.pages,
    pageCount,
    (page, count) => new InvalidPageRangeError(`Page number ${page} is out of bounds (1-${count})`)
  ) ?? [{ start: 1, end: pageCount }];
  return oneFilePerPage ? boundPageImages(selected, options.multiPageOutput) : pagesToDraw(selected, options.multiPageOutput);
}

function matchOutputPageFiles(
  files: string[],
  requestedPages: number[]
): Array<{ file: string; pageNum: number }> {
  const pageRegex = /-(\d+)\.[^.]+$/;
  const parsedFiles = files
    .map((f) => {
      const m = pageRegex.exec(f);
      let pageNum = 0;
      if (m) {
        pageNum = Number.parseInt(m[1], 10);
      } else if (files.length === 1 && requestedPages.length === 1) {
        pageNum = requestedPages[0];
      }
      return { file: f, pageNum };
    })
    .filter((item) => requestedPages.includes(item.pageNum))
    .sort((a, b) => a.pageNum - b.pageNum);

  return parsedFiles.length > 0
    ? parsedFiles
    : [...files]
        .sort((a, b) => a.localeCompare(b))
        .map((f, i) => ({ file: f, pageNum: requestedPages[i] ?? i + 1 }));
}

interface FinalizeMultiPageParams {
  singleFile?: boolean;
  tempDir: string;
  resolvedFiles: Array<{ file: string; pageNum: number }>;
  requestedPages: number[];
  tgt: string;
  baseName: string;
  options: WorkerEngineOptions;
  input: Buffer | WorkerVfsPayload;
  startTime: number;
}

async function finalizeMultiPageOutput(params: FinalizeMultiPageParams): Promise<WorkerConversionResult> {
  const {
    singleFile,
    tempDir,
    resolvedFiles,
    requestedPages,
    tgt,
    baseName,
    options,
    input,
    startTime,
  } = params;

  const isSingleOutput = singleFile || requestedPages.length === 1 || options.multiPageOutput === 'first';
  const vfsPayload = Buffer.isBuffer(input) ? undefined : input;

  if (isSingleOutput) {
    const selected = resolvedFiles[0];
    const tempOutputPath = path.join(tempDir, selected.file);
    const persistedPath = preserveOutput(tempOutputPath, tgt, options, vfsPayload);
    const result = createConversionResult(persistedPath, tgt, baseName, 'native-poppler', Date.now() - startTime);
    return withPageNumbers(result, singleFile ? requestedPages : [selected.pageNum]);
  }

  // Multi-page bundle: package into ZIP with standard formatted names: <baseName>-p001.<tgt>
  const maxPage = requestedPages.at(-1) ?? 1;
  const pageFiles = resolvedFiles.map((item) => ({
    name: pageEntryName(baseName, item.pageNum, maxPage, tgt),
    data: readSandboxOutput(path.join(tempDir, item.file)),
  }));

  const zipOutputPath = path.join(tempDir, 'pages-output.zip');
  await writeDeflatedZipFile(zipOutputPath, pageFiles);

  const persistedPath = preserveOutput(zipOutputPath, 'zip', options, vfsPayload);
  const result = createConversionResult(persistedPath, 'zip', baseName, 'native-poppler', Date.now() - startTime);
  return withPageNumbers(result, resolvedFiles.map((item) => item.pageNum));
}

interface PopplerRenderParams {
  sandboxPrefix: string;
  /** The one output file covers every selected page (a multi-page PostScript file), so it is never zipped. */
  singleFile?: boolean;
  tgt: string;
  input: Buffer | WorkerVfsPayload;
  options: WorkerEngineOptions;
  originalFilename: string;
  startTime: number;
  timeout: number;
  rasterDpi?: number;
  filterOutputFile: (fileName: string) => boolean;
  missingOutputError: string;
  /**
   * Starts rendering the first pages while the page count is being read, when the request selects no pages: the count
   * is only needed to know how many pages follow. The count is read first, every failure it reports is reported, and
   * the early run is awaited (never left running) before the job directory goes.
   */
  startEarly?: (tempDir: string, inputPath: string, signal?: AbortSignal) => EarlyRender | null;
  renderPages: (tempDir: string, inputPath: string, intervals: PageInterval[], early: EarlyRender | null, signal?: AbortSignal) => Promise<void>;
}

/** Pages 1 to `throughPage` are being rendered by `done` (it resolves once they are on disk, and rejects as the render would). */
interface EarlyRender {
  throughPage: number;
  done: Promise<void>;
}

function loadPdfInputBuffer(input: Buffer | WorkerVfsPayload): Buffer | undefined {
  if (Buffer.isBuffer(input)) {
    return input;
  }
  if (input.inputBuffer) {
    return input.inputBuffer;
  }
  return input.inputPath ? fs.readFileSync(input.inputPath) : undefined;
}

async function executePopplerRender(params: PopplerRenderParams): Promise<WorkerConversionResult | null> {
  const { sandboxPrefix, singleFile, tgt, input, options, originalFilename, startTime, timeout, rasterDpi, filterOutputFile, missingOutputError, startEarly, renderPages } =
    params;

  const baseName = safeOutputStem(originalFilename);
  try {
    return await withSandboxDir(sandboxPrefix, async (tempDir) => {
      const { inputPath } = resolveInputContext(input, 'pdf', tempDir);
      // Poppler only ever sees a PDF it can open without a password; the credential stays in qpdf's private file.
      return withDecryptedPdf(
        { inputPath, tempDir, password: options.password, timeoutMs: timeout, signal: options.signal },
        async (readablePath) => {
          // An encrypted input is read through its decrypted copy (the fallback parser and the page budget never see the ciphertext).
          const inputBuffer = readablePath === inputPath ? loadPdfInputBuffer(input) : undefined;
          const pdfBytes = inputBuffer ?? (rasterDpi === undefined ? undefined : fs.readFileSync(readablePath));
          if (rasterDpi !== undefined && pdfBytes !== undefined) {
            await checkOpenedPdfRasterPageBudget(pdfBytes, (count) => pagesOfIntervals(resolveRequestedPages(options, count, !singleFile)), rasterDpi);
          }
          let requestedIntervals: PageInterval[] = [];
          const diskLimit = officeInputBytes(readablePath) * 2 + 2 * POPPLER_MAX_FILE_SIZE;
          await runWithDirectoryGrowthWatch(
            { root: tempDir, limits: { maxBytes: diskLimit, maxEntries: ARCHIVE_SECURITY_LIMITS.MAX_FILES }, label: 'Poppler', callerSignal: options.signal },
            async (watchSignal) => {
              const early = startEarly ? startEarly(tempDir, readablePath, watchSignal) : null;
              // An early run that fails is reported where the render would have reported it, below.
              early?.done.catch(() => undefined);
              try {
                const pageCount = await countPagesOfReadablePdf(readablePath, tempDir, timeout, watchSignal, pdfBytes);
                requestedIntervals = resolveRequestedPages(options, pageCount, !singleFile);
              } catch (err) {
                await early?.done.catch(() => undefined);
                throw err;
              }
              await renderPages(tempDir, readablePath, requestedIntervals, early, watchSignal);
            }
          );

          const files = fs.readdirSync(tempDir).filter(filterOutputFile);
          if (files.length === 0) {
            throw new Error(missingOutputError);
          }

          const requestedPages = pagesOfIntervals(requestedIntervals);
          const resolvedFiles = matchOutputPageFiles(files, requestedPages);
          return finalizeMultiPageOutput({
            singleFile,
            tempDir,
            resolvedFiles,
            requestedPages,
            tgt,
            baseName,
            options,
            input,
            startTime,
          });
        }
      );
    });
  } catch (err) {
    if (options.throwOnUnavailable || isTypedRefusal(err)) {
      throw toPopplerOutputLimitError(err) ?? err;
    }
    // A missing sandbox is not a missing tool: it is never reported as "nothing converted".
    rethrowSandboxUnavailable(err);
    return null;
  }
}

async function renderPdfToImageWithPoppler(
  input: Buffer | WorkerVfsPayload,
  tgt: string,
  options: WorkerEngineOptions,
  originalFilename: string,
  startTime: number,
  timeout: number,
  maxBuffer: number
): Promise<WorkerConversionResult | null> {
  const dpi = resolvePdfRasterDpi(options);
  const pdftoppmBin = resolveBinary(BINARY_PATHS.pdftoppm, process.env.PDFTOPPM_PATH);
  if (!pdftoppmBin) {
    if (options.throwOnUnavailable) {
      throw new EngineUnavailableError('pdftoppm', 'pdftoppm binary is not installed or not in PATH');
    }
    return null;
  }

  const writePngBatch = options.intermediateRaster === true ? renderScratchPngBatch : renderPngBatch;
  return executePopplerRender({
    sandboxPrefix: 'easyconvert-poppler-img-',
    tgt,
    input,
    options,
    originalFilename,
    startTime,
    timeout,
    rasterDpi: dpi,
    filterOutputFile: (f) => f.startsWith('page') && !f.endsWith('.pdf'),
    missingOutputError: 'pdftoppm execution completed without producing any output images',
    startEarly: (tempDir, inputPath, watchSignal) => {
      if (tgt !== PNG_FORMAT || selectsPages(options) || options.multiPageOutput === 'first') return null;
      const throughPage = ppmBatchPages(dpi);
      const sandbox = { cwd: tempDir, workDir: tempDir, readDirs: [inputPath], timeoutMs: timeout, maxBuffer, memoryLimitMb: POPPLER_MEMORY_LIMIT_MB, maxFileSize: POPPLER_MAX_FILE_SIZE, networkIsolated: true, signal: watchSignal ?? options.signal };
      const prefix = path.join(tempDir, 'page');
      const done = writePngBatch(pdftoppmBin, tempDir, dpi, sandbox, buildPdftoppmArgs(tgt, options, 1, throughPage, inputPath, prefix), { start: 1, end: throughPage });
      return { throughPage, done };
    },
    renderPages: async (tempDir, inputPath, intervals, early, watchSignal) => {
      const prefix = path.join(tempDir, 'page');
      const sandbox = { cwd: tempDir, workDir: tempDir, readDirs: [inputPath], timeoutMs: timeout, maxBuffer, memoryLimitMb: POPPLER_MEMORY_LIMIT_MB, maxFileSize: POPPLER_MAX_FILE_SIZE, networkIsolated: true, signal: watchSignal ?? options.signal };
      // Poppler draws on one thread, so the batches of pages run side by side (the early batch counted among them).
      const isPng = tgt === PNG_FORMAT;
      const batchPages = isPng ? ppmBatchPages(dpi) : DIRECT_RENDER_BATCH_PAGES;
      const drawnEarly = early?.throughPage ?? 0;
      const batches = intervals.flatMap((interval) => splitIntoBatches(Math.max(interval.start, drawnEarly + 1), interval.end, batchPages));
      const draw = (batch: PageBatch): Promise<void> => {
        const args = buildPdftoppmArgs(tgt, options, batch.start, batch.end, inputPath, prefix);
        return isPng ? writePngBatch(pdftoppmBin, tempDir, dpi, sandbox, args, batch) : runPdftoppm(pdftoppmBin, args, sandbox);
      };
      await withPageRenderLanes((lanes) => runBounded(batches.map((batch) => () => draw(batch)), lanes, early?.done));
    },
  });
}

async function renderPdfToSvgWithPoppler(
  input: Buffer | WorkerVfsPayload,
  options: WorkerEngineOptions,
  originalFilename: string,
  startTime: number,
  timeout: number,
  maxBuffer: number
): Promise<WorkerConversionResult | null> {
  const pdftocairoBin = resolveBinary(BINARY_PATHS.pdftocairo, process.env.PDFTOCAIRO_PATH);
  if (!pdftocairoBin) {
    if (options.throwOnUnavailable) {
      throw new EngineUnavailableError('pdftocairo', 'pdftocairo binary is not installed or not in PATH');
    }
    return null;
  }

  return executePopplerRender({
    sandboxPrefix: 'easyconvert-poppler-svg-',
    tgt: 'svg',
    input,
    options,
    originalFilename,
    startTime,
    timeout,
    filterOutputFile: (f) => f.endsWith('.svg'),
    missingOutputError: 'pdftocairo execution completed without producing any output SVG files',
    renderPages: async (tempDir, inputPath, intervals, _early, watchSignal) => {
      const pages = pagesOfIntervals(intervals);
      const budget = pageLoopBudget(options, pages.length, timeout);
      // One process for each page, several at once: a long document is drawn by the cores that are there, as its PNG pages are.
      await withPageRenderLanes((lanes) =>
        runBounded(
          pages.map((p) => async () => {
            const remaining = budget.remainingMs();
            const args = ['-svg', '-f', String(p), '-l', String(p), inputPath, path.join(tempDir, `page-${p}.svg`)];
            await launchSandboxedBinary(pdftocairoBin, args, {
              cwd: tempDir, workDir: tempDir, readDirs: [inputPath],
              timeoutMs: remaining, maxBuffer, memoryLimitMb: POPPLER_MEMORY_LIMIT_MB, maxFileSize: POPPLER_MAX_FILE_SIZE, networkIsolated: true, signal: watchSignal ?? options.signal, expectedOutputBytes: 0,
            });
          }),
          lanes
        )
      );
    },
  });
}

/**
 * Converts PDF documents using native Poppler utilities (pdftoppm, pdftocairo, and pdftotext).
 */
export async function convertWithNativePoppler(
  input: Buffer | WorkerVfsPayload,
  sourceFormat: string,
  targetFormat: string,
  options: WorkerEngineOptions = {},
  originalFilename = 'file'
): Promise<WorkerConversionResult | null> {
  const src = validateFormat(sourceFormat);
  const tgt = validateFormat(targetFormat);
  if (!isPdfSourceFormat(src)) return null;

  const startTime = Date.now();
  const timeout = Math.min(stageTimeoutMs(options, 45000), 120000);
  const maxBuffer = Math.min(options.maxBufferBytes || 100 * 1024 * 1024, 500 * 1024 * 1024);

  // 1. Text extraction via pdftotext
  if (tgt === 'txt' || tgt === 'text') {
    return convertPdfToTextWithPoppler(input, options, originalFilename, startTime, timeout, maxBuffer);
  }

  // 2. High-fidelity raster rendering via pdftoppm
  if (POPPLER_IMAGE_FORMATS.has(tgt)) {
    return renderPdfToImageWithPoppler(input, tgt, options, originalFilename, startTime, timeout, maxBuffer);
  }

  // 3. Vector SVG rendering via pdftocairo
  if (tgt === 'svg') {
    return renderPdfToSvgWithPoppler(input, options, originalFilename, startTime, timeout, maxBuffer);
  }

  return null;
}

const EPS_TARGET = 'eps';
const PNG_FORMAT = 'png';
/** Poppler tools: default and ceiling for the run time, and for the bytes read from a tool's output pipes. */
const POPPLER_DEFAULT_TIMEOUT_MS = PAGE_LOOP_STAGE.defaultMs;
const POPPLER_MAX_TIMEOUT_MS = PAGE_LOOP_STAGE.maxMs;
const POPPLER_DEFAULT_MAX_BUFFER_BYTES = 100 * 1024 * 1024;
const POPPLER_MAX_BUFFER_BYTES = 500 * 1024 * 1024;

interface ChainOutputContext {
  /** The engine reported for the result: the one that did the page rendering. */
  engine: WorkerConversionResult['engineUsed'];
  baseName: string;
  options: WorkerEngineOptions;
  input: Buffer | WorkerVfsPayload;
  startTime: number;
}

/** Writes a chain's final bytes where the request asked for them, like every other engine does. */
async function persistChainOutput(buffer: Buffer, extension: string, context: ChainOutputContext): Promise<WorkerConversionResult> {
  return persistChainFile(extension, context, (outputPath) => fs.writeFileSync(outputPath, buffer));
}

/** Like {@link persistChainOutput} for a result that `write` puts into the file itself, so it is never held as one buffer. */
async function persistChainFile(
  extension: string,
  context: ChainOutputContext,
  write: (outputPath: string) => void | Promise<void>
): Promise<WorkerConversionResult> {
  return withSandboxDir('easyconvert-chain-', async (tempDir) => {
    const outputPath = path.join(tempDir, `output.${extension}`);
    await write(outputPath);
    const vfsPayload = Buffer.isBuffer(context.input) ? undefined : context.input;
    const persistedPath = preserveOutput(outputPath, extension, context.options, vfsPayload);
    return createConversionResult(persistedPath, extension, context.baseName, context.engine, Date.now() - context.startTime);
  });
}

/**
 * Re-encodes every page Poppler rendered. A single page is one file; several pages arrive as the ZIP of per-page
 * files every Poppler route returns, and leave as a ZIP with the same entry names and the new extension; `pagesAtOnce`
 * pages are encoded at a time, and the entries stay in the order of the rendered ones.
 */
async function reencodeRenderedPages(
  rendered: WorkerConversionResult,
  renderedExtension: string,
  targetExtension: string,
  encode: (page: Buffer, entryName: string, remainingMs: number) => Promise<Buffer>,
  context: ChainOutputContext,
  pagesAtOnce = 1
): Promise<WorkerConversionResult> {
  const timeout = Math.min(stageTimeoutMs(context.options, POPPLER_DEFAULT_TIMEOUT_MS), POPPLER_MAX_TIMEOUT_MS);
  try {
    if (!rendered.filename.endsWith('.zip')) {
      const pageBuffer = await encode(rendered.buffer, rendered.filename, timeout);
      assertRasterOutputWithinLimit(pageBuffer.length, targetExtension, ARCHIVE_SECURITY_LIMITS.MAX_UNCOMPRESSED_SIZE, false);
      return await persistChainOutput(pageBuffer, targetExtension, context);
    }
    const pages = await ZipArchive.loadAsync(rendered.buffer);
    const entryNames = Object.keys(pages.files)
      .filter((name) => !pages.files[name].dir)
      .sort((a, b) => a.localeCompare(b));
    const budget = pageLoopBudget(context.options, entryNames.length, timeout);
    const encoded = new Array<ZipFile>(entryNames.length);
    const renderedSuffix = `.${renderedExtension}`;
    let totalEncodedBytes = 0;
    await runBounded(entryNames.map((entryName, index) => async () => {
      const remaining = budget.remainingMs();
      const stem = entryName.endsWith(renderedSuffix) ? entryName.slice(0, -renderedSuffix.length) : entryName;
      const page = await pages.files[entryName].async('nodebuffer');
      const pageBuffer = await encode(page, entryName, remaining);
      totalEncodedBytes += pageBuffer.length;
      assertRasterOutputWithinLimit(totalEncodedBytes, targetExtension, ARCHIVE_SECURITY_LIMITS.MAX_UNCOMPRESSED_SIZE, true);
      encoded[index] = { name: `${stem}.${targetExtension}`, data: pageBuffer };
    }), pagesAtOnce);
    return await persistChainFile('zip', context, (outputPath) => writeDeflatedZipFile(outputPath, encoded));
  } finally {
    // The intermediate pages are an implementation detail of this chain: never leave them on disk.
    discardPersistedOutput(rendered.filePath, context.input, context.options);
  }
}

/** The page images written by an encoder from PNG renders: page selection already happened in Poppler. */
function encoderOptions(options: WorkerEngineOptions): ConversionOptions {
  return { ...options, page: undefined, pages: undefined, multiPageOutput: undefined, password: undefined };
}

/** Options for a chain's first step: its output is an intermediate, so it is never written to the requested path. */
function intermediateOptions(options: WorkerEngineOptions): WorkerEngineOptions {
  return { ...options, outputPath: undefined } as WorkerEngineOptions;
}

/** PDF pages to avif, bmp, gif, ico, odd, psd or webp: pdftoppm renders PNG pages, then the image encoder writes the target. */
async function convertPdfToEncodedRaster(
  input: Buffer | WorkerVfsPayload,
  tgt: string,
  options: WorkerEngineOptions,
  originalFilename: string,
  context: ChainOutputContext
): Promise<WorkerConversionResult | null> {
  if (tgt === 'bmp') {
    let pdfBytes: Buffer | undefined;
    try { pdfBytes = loadPdfInputBuffer(input); } catch { pdfBytes = undefined; }
    await assertPdfBmpOutputWithinLimit(
      pdfBytes, options, (count) => pagesOfIntervals(resolveRequestedPages(options, count, true)), ARCHIVE_SECURITY_LIMITS.MAX_UNCOMPRESSED_SIZE
    );
  }
  const rendered = await convertWithNativePoppler(input, 'pdf', PNG_FORMAT, { ...intermediateOptions(options), intermediateRaster: true }, originalFilename);
  if (!rendered) return null;
  return withPageRenderLanes((lanes) =>
    reencodeRenderedPages(
      rendered, PNG_FORMAT, tgt,
      async (page, entryName, remainingMs) => (await convertImage(page, tgt, { ...encoderOptions(options), timeoutMs: remainingMs }, entryName, PNG_FORMAT)).buffer,
      context, lanes
    )
  );
}

/**
 * PDF pages to DXF, EMF or WMF: pdftocairo draws each page as SVG geometry and the writer of the target (`svg-page-encoders.ts`)
 * turns the geometry into the format, reading the PDF's text layer for a page whose bitmap-font characters DXF writes as text.
 */
async function convertPdfToSvgPageFormat(
  input: Buffer | WorkerVfsPayload,
  tgt: string,
  options: WorkerEngineOptions,
  originalFilename: string,
  context: ChainOutputContext
): Promise<WorkerConversionResult | null> {
  const rendered = await convertWithNativePoppler(input, 'pdf', SVG_FORMAT, intermediateOptions(options), originalFilename);
  if (!rendered) return null;
  return withConversionWarnings(() => withSvgPageEncoder(tgt, rendered, () => loadPdfInputBuffer(input), options, (encode) => withPageRenderLanes((lanes) => reencodeRenderedPages(rendered, SVG_FORMAT, tgt, encode, context, lanes)), { officeSuite: officeMetafileRun((page, source, to) => convertWithHeadlessOffice(page, source, to, { ...intermediateOptions(options), throwOnUnavailable: true, password: undefined, page: undefined, pages: undefined }, 'page.pdf'), (filePath) => discardPersistedOutput(filePath, input, options)), pageRaster: pageRasterRun((poppler) => convertWithNativePoppler(input, 'pdf', PNG_FORMAT, { ...intermediateOptions(options), intermediateRaster: true, throwOnUnavailable: true, ...poppler }, originalFilename), (filePath) => discardPersistedOutput(filePath, input, options)) }));
}

/**
 * PDF pages to PostScript with pdftops. PostScript holds many pages: one file covers the selected pages, which
 * must be consecutive. EPS holds one picture, so each page becomes its own EPS file and several pages come back
 * as the ZIP of per-page files every Poppler route returns (`multiPageOutput: 'first'` keeps page one).
 */
async function convertPdfToPostScript(
  input: Buffer | WorkerVfsPayload,
  tgt: string,
  options: WorkerEngineOptions,
  originalFilename: string,
  startTime: number
): Promise<WorkerConversionResult | null> {
  const pdftopsBin = resolveBinary(BINARY_PATHS.pdftops, process.env.PDFTOPS_PATH);
  if (!pdftopsBin) {
    if (options.throwOnUnavailable) {
      throw new EngineUnavailableError('pdftops', 'pdftops binary is not installed or not in PATH');
    }
    return null;
  }
  const timeout = Math.min(stageTimeoutMs(options, POPPLER_DEFAULT_TIMEOUT_MS), POPPLER_MAX_TIMEOUT_MS);
  const maxBuffer = Math.min(options.maxBufferBytes || POPPLER_DEFAULT_MAX_BUFFER_BYTES, POPPLER_MAX_BUFFER_BYTES);
  const isEps = tgt === EPS_TARGET;
  const run = (tempDir: string, inputPath: string, args: string[], budget: PageLoopBudget, watchSignal?: AbortSignal) =>
    launchSandboxedBinary(pdftopsBin, args, { cwd: tempDir, workDir: tempDir, readDirs: [inputPath], timeoutMs: budget.remainingMs(), maxBuffer, memoryLimitMb: POPPLER_MEMORY_LIMIT_MB, maxFileSize: POPPLER_MAX_FILE_SIZE, networkIsolated: true, signal: watchSignal ?? options.signal, expectedOutputBytes: 0 });

  return executePopplerRender({
    sandboxPrefix: 'easyconvert-poppler-ps-',
    singleFile: !isEps,
    tgt,
    input,
    options,
    originalFilename,
    startTime,
    timeout,
    filterOutputFile: (f) => f.endsWith(`.${tgt}`),
    missingOutputError: `pdftops execution completed without producing any .${tgt} output`,
    renderPages: async (tempDir, inputPath, intervals, _early, watchSignal) => {
      if (isEps) {
        const epsPages = pagesOfIntervals(intervals);
        const budget = pageLoopBudget(options, epsPages.length, timeout);
        await withPageRenderLanes((lanes) => writeEpsPages(epsPages, tempDir, inputPath, (dir, args) => run(dir, inputPath, args, budget, watchSignal), lanes));
        return;
      }
      if (intervals.length !== 1) {
        throw new InvalidPageRangeError('PostScript output holds one run of consecutive pages: select a single range such as 2-4.');
      }
      const { start: first, end: last } = intervals[0];
      await run(tempDir, inputPath, ['-f', String(first), '-l', String(last), inputPath, path.join(tempDir, `output.${tgt}`)], pageLoopBudget(options, 1, timeout), watchSignal);
    },
  });
}

/**
 * A rendered PDF as HTML: the document text, page by page, from the in-process PDF reader. It fails with a typed
 * error when the pages hold no text, so a presentation of pictures never becomes an empty page.
 */
async function convertPdfToHtml(
  pdf: Buffer,
  options: WorkerEngineOptions,
  originalFilename: string,
  input: Buffer | WorkerVfsPayload,
  engine: WorkerConversionResult['engineUsed']
): Promise<WorkerConversionResult> {
  const startTime = Date.now();
  const baseName = safeOutputStem(originalFilename);
  const html = await convertFile(pdf, 'pdf', HTML_TARGET, encoderOptions(options), `${baseName}.pdf`);
  const body = HTML_BODY_PATTERN.exec(html.buffer.toString('utf-8'))?.[1] ?? '';
  if (body.replace(HTML_TAG_PATTERN, '').trim() === '') {
    throw new ConversionFailedError('The rendered pages hold no text, so there is nothing to write as HTML.');
  }
  return persistChainOutput(html.buffer, HTML_TARGET, { engine, baseName, options, input, startTime });
}

/**
 * Turns a PDF into any target a native tool chain writes from PDF pages: Poppler images and SVG, the encoded
 * rasters (pdftoppm, then the image encoder), PostScript and EPS (pdftops) and DXF (pdftocairo, then the DXF
 * writer). Returns null for any other target, and for a missing tool unless the caller asked for an error.
 */
export async function convertPdfPagesWithNativeTools(
  input: Buffer | WorkerVfsPayload,
  targetFormat: string,
  options: WorkerEngineOptions = {},
  originalFilename = 'file'
): Promise<WorkerConversionResult | null> {
  const tgt = validateFormat(targetFormat);
  if (!isPdfChainTarget(tgt)) return null;
  const startTime = Date.now();
  const baseName = safeOutputStem(originalFilename);
  const context: ChainOutputContext = { engine: 'native-poppler', baseName, options, input, startTime };
  if (ENCODED_RASTER_TARGETS.has(tgt)) return convertPdfToEncodedRaster(input, tgt, options, originalFilename, context);
  if (isSvgPageTarget(tgt)) return convertPdfToSvgPageFormat(input, tgt, options, originalFilename, context);
  if (POSTSCRIPT_TARGETS.has(tgt)) return convertPdfToPostScript(input, tgt, options, originalFilename, startTime);
  return convertWithNativePoppler(input, 'pdf', tgt, options, originalFilename);
}

/**
 * Decodes camera RAW sensor data natively with LibRaw (`dcraw_emu`) into a 16-bit sRGB TIFF, then
 * encodes the requested target from it with the in-process image pipeline.
 */
export async function convertWithNativeRaw(
  input: Buffer | WorkerVfsPayload,
  sourceFormat: string,
  targetFormat: string,
  options: WorkerEngineOptions = {},
  originalFilename = 'file'
): Promise<WorkerConversionResult | null> {
  const src = validateFormat(sourceFormat);
  const tgt = validateFormat(targetFormat);
  if (!RAW_CAMERA_FORMATS.has(src) || RAW_PACKAGING_TARGETS.has(tgt)) return null;
  const dcrawBin = resolveBinary(BINARY_PATHS.dcrawEmu, process.env.DCRAW_EMU_PATH);
  if (!dcrawBin) {
    if (options.throwOnUnavailable) {
      throw new EngineUnavailableError('dcraw_emu', 'dcraw_emu (libraw-bin) is not installed or not in PATH');
    }
    return null;
  }

  const baseName = safeOutputStem(originalFilename);
  const startTime = Date.now();
  const timeout = Math.min(stageTimeoutMs(options, RAW_DECODE_DEFAULT_TIMEOUT_MS), RAW_DECODE_MAX_TIMEOUT_MS);

  return withConversionWarnings(() => withSandboxDir('easyconvert-raw-', async (tempDir) => {
    const { inputPath } = resolveInputContext(input, src, tempDir);
    assertRawSensorPixels(inputPath);
    const snapshotDecoder = () => resolveBinary(BINARY_PATHS.dcrawEmuHe, process.env.DCRAW_EMU_HE_PATH);
    const decoder = rawDecoderFor(src, inputPath, dcrawBin, snapshotDecoder);
    const decodedPath = path.join(tempDir, 'decoded.tiff');
    let decoderStderr = '';
    const decode = (program: string) => launchSandboxedBinary(program, [...RAW_DECODE_FLAGS, '-Z', decodedPath, inputPath], {
      cwd: tempDir, workDir: tempDir, readDirs: [inputPath], timeoutMs: timeout,
      maxBuffer: options.maxBufferBytes || 100 * 1024 * 1024, maxFileSize: RAW_DECODE_MAX_OUTPUT_BYTES,
      memoryLimitMb: RAW_DECODE_MEMORY_LIMIT_MB, networkIsolated: true, signal: options.signal, expectedOutputBytes: 0,
      ...(src === 'raf' ? { env: { OMP_NUM_THREADS: '1' } } : {}),
    });
    try {
      const run = await decodeWithSnapshotFallback(decode, decoder, snapshotDecoder);
      decoderStderr = run.stderr.toString('utf-8').trim();
    } catch (err) {
      if (err instanceof SandboxedBufferLimitError || err instanceof SandboxedMemoryLimitError) {
        // The decoder hit its output-size or memory ceiling: the input demands more than the limits allow.
        throw new RawDecodeError(`Native RAW decoder exceeded its output limit or memory limit on the .${src} file`);
      }
      if (err instanceof SandboxedProcessError) {
        recordDecoderOutput(err.stderr);
        throw new RawDecodeError(
          `Native RAW decoder rejected the .${src} file`,
          RAW_DECODE_UNRECOGNIZED_PATTERN.test(err.stderr)
        );
      }
      throw err;
    }
    if (!sandboxOutputSize(decodedPath)) {
      throw new RawDecodeError(`Native RAW decoder produced no image for the .${src} file`);
    }

    // LibRaw reports damaged input on stderr and may still exit 0 with a partly filled image.
    const corruptedAt = decoderWarningOffset({ src, stderr: decoderStderr, inputPath });
    const layout = readDecodedTiffLayout(decodedPath);
    assertWithinPixelCap(layout);
    assertCompleteDecodedImage(decodedPath, layout);
    assertDecodedRawWhole({ src, inputPath, decodedPath, layout, warned: corruptedAt !== null });

    let converted = await convertImage(developedRawPicture(decodedPath, layout, tgt), tgt, options, originalFilename, 'tiff');
    if (tgt === 'png' && wantsPngOptimiser(options)) {
      converted = await withOptimisedPng(converted, { signal: options.signal });
    }
    const tempOutputPath = path.join(tempDir, `output.${tgt}`);
    fs.writeFileSync(tempOutputPath, converted.buffer);
    const persistedPath = preserveOutput(tempOutputPath, tgt, options, Buffer.isBuffer(input) ? undefined : input);
    if (corruptedAt !== null) reportConversionWarning(dataCorruptedWarning(corruptedAt));
    return createConversionResult(persistedPath, tgt, baseName, 'native-raw', Date.now() - startTime);
  }));
}

/**
 * Writes an SVG (or a Sketch or sK1 drawing, read into one) as a vector PDF with librsvg's `rsvg-convert` (see svg-render.ts). The SVG is sanitised first and the renderer
 * runs in the sandbox without network. Returns null when the target is not PDF or `rsvg-convert` is missing and the caller
 * did not ask for an error.
 */
export async function convertWithNativeSvg(
  input: Buffer | WorkerVfsPayload,
  sourceFormat: string,
  targetFormat: string,
  options: WorkerEngineOptions = {},
  originalFilename = 'file'
): Promise<WorkerConversionResult | null> {
  const src = validateFormat(sourceFormat);
  const tgt = validateFormat(targetFormat);
  if (!isSvgRouteSource(src) || tgt !== PDF_SOURCE_FORMAT) return null;
  const renderer = resolveBinary(BINARY_PATHS.rsvgConvert, process.env.RSVG_CONVERT_PATH);
  if (!renderer) {
    if (options.throwOnUnavailable) {
      throw new EngineUnavailableError('rsvg-convert', 'rsvg-convert (librsvg2-bin) is not installed or not in PATH');
    }
    return null;
  }
  const svg = normalizeSvgForRendering(sanitizeSvgDocument(await svgTextOfSource(src, readRawInputBuffer(input))));
  return renderSvgAsPdf({ svg, renderer, input, options, originalFilename });
}

/** A program that draws the pages of a source no other engine can: it writes a PDF (the XPS and DjVu routes also count its pages). */
interface FixedPageRoute {
  sources: ReadonlySet<string>;
  /** The engine a request names to choose this route. */
  engine: EngineId;
  /** The engine label and the prefix of the fallback chain entry. */
  label: string;
  /** The key of the program in `BINARY_PATHS`; its path setting in the environment is `<BINARY>_PATH`. */
  binary: string;
  /** The program as the unavailable error names it. */
  program: string;
  render: (job: PostScriptJob & Pick<XpsJob, 'countPdfPages'>) => Promise<WorkerConversionResult | null>;
}
/**
 * PostScript (EPS, PS) goes through the interpreter (postscript-render.ts), XPS and OpenXPS through GhostXPS (xps-render.ts),
 * DjVu through `ddjvu` (djvu-render.ts). All hand the PDF, for targets other than PDF, to the native tools every PDF source uses (Poppler images and SVG, the
 * encoded rasters, pdftops and the DXF writer).
 */
const FIXED_PAGE_ROUTES: readonly FixedPageRoute[] = [
  { sources: FIXED_PAGE_SOURCES.ghostscript, engine: 'ghostscript', label: 'native-postscript', binary: 'ps2pdf', program: 'ps2pdf (Ghostscript)', render: convertPostScript },
  { sources: FIXED_PAGE_SOURCES.ghostxps, engine: 'ghostxps', label: 'native-xps', binary: 'gxps', program: 'gxps (GhostXPS)', render: convertXps },
  { sources: FIXED_PAGE_SOURCES.djvulibre, engine: 'djvulibre', label: 'native-djvu', binary: 'ddjvu', program: 'ddjvu (djvulibre)', render: convertDjvu },
];
/** What a fixed page route is asked to draw: the source, its bytes and the request. */
type FixedPageRequest = Pick<PostScriptJob, 'input' | 'src' | 'tgt' | 'options' | 'originalFilename'>;
/**
 * Draws a source of `route` and returns null when its program is missing and the caller did not ask for an error; with
 * `throwOnUnavailable` a missing program is an EngineUnavailableError.
 */
async function convertWithFixedPageRoute(route: FixedPageRoute, request: FixedPageRequest): Promise<WorkerConversionResult | null> {
  const interpreter = resolveBinary(BINARY_PATHS[route.binary], process.env[`${route.binary.toUpperCase()}_PATH`]);
  if (!interpreter && request.options.throwOnUnavailable) throw new EngineUnavailableError(route.binary, `${route.program} is not installed or not in PATH`);
  if (!interpreter) return null;
  return route.render({ ...request, interpreter, convertPdfPages: convertPdfPagesWithNativeTools, countPdfPages: countPagesOfReadablePdf });
}

/**
 * Decodes Sigma X3F and Raspberry Pi RAW frames in-process into 16-bit sRGB and encodes the requested
 * target from it. Returns null when the file is not one of those layouts (a `.raw` file without a
 * "BRCM" block belongs to the LibRaw engine), so the caller can route it elsewhere.
 */
export async function convertWithInProcessRawSensor(
  input: Buffer | WorkerVfsPayload,
  sourceFormat: string,
  targetFormat: string,
  options: WorkerEngineOptions = {},
  originalFilename = 'file'
): Promise<WorkerConversionResult | null> {
  const src = validateFormat(sourceFormat);
  const tgt = validateFormat(targetFormat);
  if (!IN_PROCESS_RAW_SENSOR_FORMATS.has(src) || RAW_PACKAGING_TARGETS.has(tgt)) return null;
  const file = readRawInputBuffer(input);
  const recognized = src === 'x3f' ? isX3f(file) : findBrcmTrailer(file) >= 0;
  if (!recognized) return null;

  const startTime = Date.now();
  const timeout = Math.min(stageTimeoutMs(options, RAW_DECODE_DEFAULT_TIMEOUT_MS), RAW_DECODE_MAX_TIMEOUT_MS);
  const decoded = await decodeRawInThread(src as 'x3f' | 'raw', file, timeout, options.signal);
  const intermediate = encode16BitTiff(decoded.width, decoded.height, decoded.rgb16);
  const converted = await convertImage(intermediate, tgt, options, originalFilename, 'tiff');
  const baseName = safeOutputStem(originalFilename);
  return withSandboxDir('easyconvert-raw-', async (tempDir) => {
    const tempOutputPath = path.join(tempDir, `output.${tgt}`);
    fs.writeFileSync(tempOutputPath, converted.buffer);
    const persistedPath = preserveOutput(tempOutputPath, tgt, options, Buffer.isBuffer(input) ? undefined : input);
    return createConversionResult(persistedPath, tgt, baseName, 'in-process-raw', Date.now() - startTime);
  });
}

/**
 * Universal Worker Conversion Orchestrator.
 * Dispatches to native container engines first, with fail-closed security and pure TS fallback.
 */
const HTML_BODY_PATTERN = /<body[^>]*>([\s\S]*)<\/body>/i;
const HTML_TAG_PATTERN = /<[^>]*>/g;

/**
 * Renders text or HTML to PDF with LibreOffice: the staged HTML when the route has one (HTML,
 * Markdown, HWP, or text with an orientation), otherwise the text file itself.
 */
async function convertTextPdfWithHeadlessOffice(
  input: Buffer | WorkerVfsPayload,
  src: string,
  options: WorkerEngineOptions,
  originalFilename: string,
  stagedHtml?: Buffer
): Promise<WorkerConversionResult | null> {
  if (!stagedHtml) {
    return convertWithHeadlessOffice(input, src, 'pdf', options, originalFilename);
  }
  if (!resolveBinary(BINARY_PATHS.soffice, process.env.SOFFICE_PATH)) {
    throw new EngineUnavailableError('soffice', 'LibreOffice binary is not installed or not in PATH');
  }
  const stagedInput: Buffer | WorkerVfsPayload = Buffer.isBuffer(input) ? stagedHtml : { inputBuffer: stagedHtml, outputPath: input.outputPath };
  return convertWithHeadlessOffice(stagedInput, HTML_FORMAT, 'pdf', options, originalFilename);
}

function utf8WhitespaceSpan(buf: Uint8Array, i: number): number {
  const b0 = buf[i];
  if (b0 === 0x20 || (b0 >= 0x09 && b0 <= 0x0d)) return 1;
  const rem = buf.length - i;
  if (b0 === 0xc2 && rem >= 2 && buf[i + 1] === 0xa0) return 2;
  if (rem < 3) return 0;
  const b1 = buf[i + 1];
  const b2 = buf[i + 2];
  if (b0 === 0xef && b1 === 0xbb && b2 === 0xbf) return 3;
  if (b0 === 0xe3 && b1 === 0x80 && b2 === 0x80) return 3;
  if (b0 === 0xe1 && b1 === 0x9a && b2 === 0x80) return 3;
  if (b0 !== 0xe2) return 0;
  if (b1 === 0x81 && b2 === 0x9f) return 3;
  if (b1 !== 0x80) return 0;
  return (b2 >= 0x80 && b2 <= 0x8a) || b2 === 0xa8 || b2 === 0xa9 || b2 === 0xaf ? 3 : 0;
}

/** Whether UTF-8 text bytes hold any non-whitespace character in O(1) memory (form feeds and BOM count as blank). */
export function hasNonWhitespaceBytes(buf: Uint8Array): boolean {
  let i = 0;
  while (i < buf.length) {
    const span = utf8WhitespaceSpan(buf, i);
    if (span === 0) return true;
    i += span;
  }
  return false;
}

function hasNonWhitespaceOutput(res: WorkerConversionResult): boolean {
  if (!res.filePath) return hasNonWhitespaceBytes(res.buffer);
  const fd = fs.openSync(res.filePath, 'r');
  const chunk = Buffer.allocUnsafe(4096);
  let carry = 0;
  try {
    for (;;) {
      const read = fs.readSync(fd, chunk, carry, chunk.length - carry, null);
      const total = carry + read;
      if (total === 0) return false;
      const view = chunk.subarray(0, total);
      const limit = read === 0 ? total : Math.max(0, total - 2);
      let i = 0;
      while (i < limit) {
        const span = utf8WhitespaceSpan(view, i);
        if (span === 0) return true;
        i += span;
      }
      if (read === 0) return hasNonWhitespaceBytes(view.subarray(i));
      carry = total - i;
      if (carry > 0) chunk.copyWithin(0, i, total);
    }
  } finally {
    fs.closeSync(fd);
  }
}

function attachFallbackChain(
  result: WorkerConversionResult,
  fallbackChain: string[] | undefined,
  metadata?: WorkerConversionResult['metadata']
): WorkerConversionResult {
  const descriptors = Object.getOwnPropertyDescriptors(result);
  descriptors.fallbackChain = { value: fallbackChain, writable: true, enumerable: true, configurable: true };
  if (metadata !== undefined) {
    descriptors.metadata = { value: metadata, writable: true, enumerable: true, configurable: true };
  }
  return Object.create(Object.getPrototypeOf(result), descriptors) as WorkerConversionResult;
}

/** Deletes an engine's temporary output file unless it is the destination the caller asked for. */
function discardPersistedOutput(filePath: string | undefined, input: Buffer | WorkerVfsPayload, options: WorkerEngineOptions): void {
  if (!filePath) return;
  const requestedOutput = (Buffer.isBuffer(input) ? undefined : input.outputPath) || (options as { outputPath?: string }).outputPath;
  if (filePath === requestedOutput) return;
  fs.rmSync(filePath, { force: true });
}

/**
 * Converts one file. The images an HTML page names are fetched through one session for the whole call, so the caps on
 * their number, size and time hold across the LibreOffice route and the in-process route that may follow it.
 */
export function executeWorkerConversion(
  input: Buffer | WorkerVfsPayload,
  sourceFormat: string,
  targetFormat: string,
  options: WorkerEngineOptions = {},
  originalFilename = 'file'
): Promise<WorkerConversionResult> {
  // Options that are not an object are refused by the conversion itself; here only their signal is read.
  return runWithImageFetchSession(options?.signal, () => convertWithOfficeSuiteRoutes(input, sourceFormat, targetFormat, options, originalFilename));
}

/** What the office-suite routes run on: the LibreOffice run, the whole conversion of the interchange file, and the clean-up of intermediate output. */
const OFFICE_SUITE_DEPS: OfficeSuiteRouteDeps = {
  writeWithOfficeSuite: convertWithHeadlessOffice,
  convert: convertWithOfficeSuiteRoutes,
  discardOutput: discardPersistedOutput,
};

/**
 * One conversion of the request's image session. A target only calibre writes, or a book only calibre reads, goes to `ebook-convert`; a text pair pandoc writes goes to `pandoc`; a format only the office
 * suite reads goes to a target it does not write through an interchange file, a table written as `.xls` through an XLSX workbook;
 * any other conversion runs the engines, and a legacy Office document that the strict in-process reader refuses is then tried by
 * the office suite.
 */
async function convertWithOfficeSuiteRoutes(
  input: Buffer | WorkerVfsPayload,
  sourceFormat: string,
  targetFormat: string,
  options: WorkerEngineOptions = {},
  originalFilename = 'file'
): Promise<WorkerConversionResult> {
  assertConversionOptionsObject(options, targetFormat);
  options.signal?.throwIfAborted();
  const request = { input, src: validateFormat(sourceFormat), tgt: validateFormat(targetFormat), options, originalFilename };
  if (isSubtitlePair(request.src, request.tgt)) return convertSubtitle(request, resolveBinary(BINARY_PATHS.ffmpeg, process.env.FFMPEG_PATH), assertNotSpoofedFileVfs);
  if (isCalibreOnlyPair(request.src, request.tgt)) {
    assertNotSpoofedFileVfs(input, request.src, originalFilename);
    return convertWithCalibre(OFFICE_SUITE_DEPS, request, resolveBinary(BINARY_PATHS.ebookConvert, process.env.EBOOK_CONVERT_PATH));
  }
  if (isPandocPair(request.src, request.tgt)) return convertWithPandoc(request, resolveBinary(BINARY_PATHS.pandoc, process.env.PANDOC_PATH), assertNotSpoofedFileVfs);
  const interchange = interchangeFor(request, isPdfChainTarget(request.tgt) || ARCHIVE_TARGET_FORMATS.has(request.tgt));
  // An interchange file and an .xls are written by the office suite or the table writers, which have not checked the declared source.
  if (interchange !== undefined || request.tgt === BIFF8_TARGET) assertNotSpoofedFileVfs(input, request.src, originalFilename);
  return (interchange !== undefined
    ? convertThroughInterchange(OFFICE_SUITE_DEPS, request, interchange)
    : convertBridgedTarget(OFFICE_SUITE_DEPS, request, () => convertMarkupPageImages(OFFICE_SUITE_DEPS, request, () => convertXlsTarget(OFFICE_SUITE_DEPS, request, () => convertWithinImageSession(input, sourceFormat, targetFormat, options, originalFilename))))).catch(async (refusal: unknown) => {
    const retried = (interchange === undefined && options.engine !== BUILT_IN_ENGINE ? await retryRefusedLegacyDocument(OFFICE_SUITE_DEPS, request, refusal) : undefined) ?? await retryRefusedEbookWithCalibre(OFFICE_SUITE_DEPS, request, refusal, resolveBinary(BINARY_PATHS.ebookConvert, process.env.EBOOK_CONVERT_PATH));
    if (retried) return retried;
    throw refusal;
  });
}

/**
 * The PDF the in-process renderer draws for an HTML page, when the office suite's PDF has words past the edge of their page
 * (docs/policy-decisions.md entry 90), and `null` when the office suite's PDF stays: no word is past an edge, the PDF could not be
 * checked, the request needs the office suite (a PDF standard) or forbids the in-process engine, or the in-process renderer
 * refuses the page. The office suite's output is discarded only once the other PDF exists.
 */
/** Whether the in-process converter may run for this request: not when it forbids the fallback, nor when it chose a program as its engine. */
function inProcessAllowed(options: WorkerEngineOptions): boolean {
  return options.inProcessFallback !== false && engineAllowsRoute(options.engine, BUILT_IN_ENGINE);
}

async function inProcessPdfInsteadOfOverflow(
  officeRes: WorkerConversionResult,
  request: { input: Buffer | WorkerVfsPayload; src: string; options: WorkerEngineOptions; originalFilename: string },
  startTime: number
): Promise<WorkerConversionResult | null> {
  const { input, src, options, originalFilename } = request;
  if (options.pdfStandard || !inProcessAllowed(options)) return null;
  const overflow = await wordsPastEdgeOfOfficePdf(officeRes);
  if (overflow === null) return null;
  options.signal?.throwIfAborted();
  let rendered: ConversionResult;
  try {
    rendered = await convertFile(readRawInputBuffer(input), src, 'pdf', options, originalFilename);
  } catch {
    // An aborted job ends here; any other refusal leaves the office suite's PDF as it was.
    options.signal?.throwIfAborted();
    return null;
  }
  discardPersistedOutput(officeRes.filePath, input, options);
  const vfsPayload = Buffer.isBuffer(input) ? undefined : input;
  return internalFallbackResult(rendered, inProcessOutputPath('pdf', options, vfsPayload), startTime, {
    reason: overflow,
    chain: [`native-soffice: ${overflow}`],
  });
}

async function convertWithinImageSession(
  input: Buffer | WorkerVfsPayload,
  sourceFormat: string,
  targetFormat: string,
  options: WorkerEngineOptions = {},
  originalFilename = 'file'
): Promise<WorkerConversionResult> {
  assertConversionOptionsObject(options, targetFormat);
  // An aborted job (deadline, cancel) starts no further stage: work that cannot be interrupted must not begin.
  options.signal?.throwIfAborted();
  const declaredSource = validateFormat(sourceFormat);
  const tgt = validateFormat(targetFormat);
  const startTime = Date.now();

  // Fail-closed verification against spoofed file extensions before any native engine execution
  assertNotSpoofedFileVfs(input, declaredSource, originalFilename);
  // An Illustrator file takes the path of the format it is written in (PDF or PostScript); packaging keeps the file as it is.
  const src = declaredSource === ILLUSTRATOR_FORMAT && !RAW_PACKAGING_TARGETS.has(tgt) ? illustratorRouteFormat(input) : declaredSource;

  let fallbackReason: string | undefined;
  let lastUnavailable: EngineUnavailableError | undefined;
  const fallbackChain: string[] = [];
  const nativeOptions: WorkerEngineOptions = { ...options, throwOnUnavailable: true };
  const textPdfRoute = await planTextPdfRoute(input, src, tgt, originalFilename, options.orientation, {
    requireResources: options.requireResources,
    signal: options.signal,
    forceNative: options.engine === 'libreoffice',
  });
  const isNativeTextPdf = Boolean(textPdfRoute?.preferNative);
  const plan = planNativeRoutes({ src, tgt, input, options: nativeOptions, isNativeTextPdf });

  // 1. Native Headless Office
  await assertDrawingPackage(input, src);
  if (plan.libreoffice) {
    try {
      const officeRes = isNativeTextPdf
        ? await convertTextPdfWithHeadlessOffice(input, src, nativeOptions, originalFilename, textPdfRoute?.stagedHtml)
        : await convertWithHeadlessOffice(input, src, tgt, nativeOptions, originalFilename);
      if (officeRes) {
        const inProcessPdf = isNativeTextPdf && HTML_SOURCES.has(src) ? await inProcessPdfInsteadOfOverflow(officeRes, { input, src, options, originalFilename }, startTime) : null;
        if (inProcessPdf) return inProcessPdf;
        const stagedWarnings = isNativeTextPdf ? (textPdfRoute?.stagedWarnings ?? []) : [];
        return attachFallbackChain(
          officeRes,
          fallbackChain.length > 0 ? fallbackChain : undefined,
          stagedWarnings.length > 0 ? { ...officeRes.metadata, warnings: stagedWarnings } : undefined
        );
      }
    } catch (err) {
      rethrowSandboxUnavailable(err);
      // A request that chose LibreOffice has no in-process render to fall back to: its own failure stands.
      if (isNativeTextPdf && !inProcessAllowed(options) && !(err instanceof EngineUnavailableError)) throw err;
      if (isNativeTextPdf && !options.signal?.aborted) {
        // Text and HTML: a LibreOffice that is missing, fails or times out never surfaces as an untyped error.
        const message = err instanceof Error ? err.message : String(err);
        if (options.pdfStandard) {
          throw new EngineUnavailableError('soffice', `Native LibreOffice engine is required for pdfStandard '${options.pdfStandard}': ${message}`);
        }
        fallbackChain.push(`native-soffice: ${message}`);
        fallbackReason = message;
        if (err instanceof EngineUnavailableError) lastUnavailable = err;
      } else if (err instanceof EngineUnavailableError) {
        if (plan.recalculate) {
          throw new EngineUnavailableError(
            'soffice',
            `Spreadsheet formula recalculation requires native LibreOffice engine: ${err.message}`
          );
        }
        if (options.pdfStandard) {
          throw new EngineUnavailableError(
            'soffice',
            `Native LibreOffice engine is required for pdfStandard '${options.pdfStandard}': ${err.reason}`
          );
        }
        fallbackChain.push(`native-soffice: ${err.message}`);
        fallbackReason = err.message;
        lastUnavailable = err;
      } else {
        throw asUnreadableDocument(err, src);
      }
    }
  }

  // 1b. Office Documents -> pages via LibreOffice + native PDF tools: Poppler images and SVG, the encoded
  // rasters, PostScript and EPS, DXF; a presentation LibreOffice only reads also becomes HTML.
  if (plan.libreofficePages) {
    let intermediatePdf: WorkerConversionResult | null = null;
    try {
      intermediatePdf = await convertWithHeadlessOffice(input, src, 'pdf', withOfficePageChainLimits(src, nativeOptions), originalFilename);
      if (intermediatePdf) {
        const popplerInput = intermediatePdf.filePath
          ? { inputPath: intermediatePdf.filePath }
          : intermediatePdf.buffer;
        const popplerRes = plan.presentationHtml
          ? await convertPdfToHtml(intermediatePdf.buffer, nativeOptions, originalFilename, input, intermediatePdf.engineUsed)
          : await convertPdfPagesWithNativeTools(popplerInput, tgt, withOfficePageChainLimits(src, nativeOptions), originalFilename);
        if (popplerRes) {
          return attachFallbackChain(
            popplerRes,
            fallbackChain.length > 0 ? fallbackChain : undefined
          );
        }
      }
    } catch (err) {
      rethrowSandboxUnavailable(err);
      if (isPasswordHandlingUnavailable(err, options.password)) {
        throw err;
      }
      if (err instanceof EngineUnavailableError) {
        fallbackChain.push(`office-poppler-chain: ${err.message}`);
        fallbackReason = err.message;
        lastUnavailable = err;
      } else {
        throw asUnreadableDocument(err, src);
      }
    } finally {
      // The intermediate PDF is an implementation detail of this chain: never leave it on disk.
      discardPersistedOutput(intermediatePdf?.filePath, input, options);
    }
  }

  // 1c. In-process sensor decode for the camera files LibRaw cannot open (Sigma X3F, Raspberry Pi frames).
  if (plan.rawSensor) {
    try {
      const sensorRes = await convertWithInProcessRawSensor(input, src, tgt, nativeOptions, originalFilename);
      if (sensorRes) {
        return attachFallbackChain(
          sensorRes,
          fallbackChain.length > 0 ? fallbackChain : undefined
        );
      }
    } catch (err) {
      if (err instanceof RawDecodeError && err.unrecognized && options.allowEmbeddedPreview) {
        fallbackChain.push(`native-raw: ${err.message}`);
        fallbackReason = err.message;
      } else {
        throw err;
      }
    }
  }

  // 1c''. SVG drawings written as PDF: librsvg keeps the vectors and the text. A worker without it keeps the in-process raster page.
  if (plan.svg) {
    try {
      const svgRes = await convertWithNativeSvg(input, src, tgt, nativeOptions, originalFilename);
      if (svgRes) return attachFallbackChain(svgRes, fallbackChain.length > 0 ? fallbackChain : undefined);
    } catch (err) {
      rethrowSandboxUnavailable(err);
      if (err instanceof EngineUnavailableError) {
        fallbackChain.push(`native-svg: ${err.message}`);
        fallbackReason = err.message;
      } else {
        throw err;
      }
    }
  }

  // 1c'. PostScript, XPS and DjVu sources: the program that draws them, then the native PDF tools for every page target.
  const fixedPageRoute = FIXED_PAGE_ROUTES.find((route) => route.engine === plan.fixedPage);
  if (fixedPageRoute) {
    try {
      const pageRes = await convertWithFixedPageRoute(fixedPageRoute, { input, src, tgt, options: nativeOptions, originalFilename });
      if (pageRes) return attachFallbackChain(pageRes, fallbackChain.length > 0 ? fallbackChain : undefined);
    } catch (err) {
      rethrowSandboxUnavailable(err);
      if (err instanceof EngineUnavailableError) {
        fallbackChain.push(`${fixedPageRoute.label}: ${err.message}`);
        fallbackReason = err.message;
        lastUnavailable = err;
      } else {
        throw err;
      }
    }
  }

  // 1d. Native RAW sensor decode (LibRaw). Formats LibRaw does not recognize may still yield an
  // embedded preview in-process, but only when the request opted in.
  if (plan.raw) {
    try {
      const rawRes = await convertWithNativeRaw(input, src, tgt, nativeOptions, originalFilename);
      if (rawRes) return attachFallbackChain(rawRes, fallbackChain.length > 0 ? fallbackChain : undefined);
    } catch (err) {
      rethrowSandboxUnavailable(err);
      if (err instanceof EngineUnavailableError) {
        fallbackChain.push(`native-raw: ${err.message}`);
        fallbackReason = err.message;
        lastUnavailable = err;
      } else if (err instanceof RawDecodeError && err.unrecognized && options.allowEmbeddedPreview) {
        fallbackChain.push(`native-raw: ${err.message}`);
        fallbackReason = err.message;
      } else {
        throw err;
      }
    }
  }

  // 2. Native FFmpeg
  if (plan.ffmpeg) {
    try {
      const ffmpegRes = await convertWithNativeFfmpeg(input, src, tgt, nativeOptions, originalFilename);
      if (ffmpegRes) return attachFallbackChain(ffmpegRes, fallbackChain.length > 0 ? fallbackChain : undefined);
    } catch (err) {
      rethrowSandboxUnavailable(err);
      if (err instanceof EngineUnavailableError) {
        fallbackChain.push(`native-ffmpeg: ${err.message}`);
        fallbackReason = err.message;
        lastUnavailable = err;
      } else {
        throw err;
      }
    }
  }

  // 3. Native Poppler (PDF -> Image, SVG, or Text). OCR requests skip the text-layer route.
  if (plan.poppler) {
    try {
      const popplerRes = plan.pdfTextTarget ? await convertWithNativePoppler(input, src, tgt, nativeOptions, originalFilename) : await convertPdfPagesWithNativeTools(input, tgt, nativeOptions, originalFilename);
      if (popplerRes && plan.pdfTextTarget && inProcessAllowed(options) && !hasNonWhitespaceOutput(popplerRes)) {
        // No text layer: scanned pages need the in-process engine's OCR. Drop the empty output first.
        discardPersistedOutput(popplerRes.filePath, input, options);
        if (options.password) {
          // The in-process engine would receive the still-encrypted original and cannot honour the password.
          throw new UnsupportedOptionError(
            'OCR of a password-protected PDF is not supported: the PDF has no text layer and the in-process OCR engine cannot decrypt it.'
          );
        }
        fallbackChain.push('native-poppler: pdftotext found no text layer');
      } else if (popplerRes) {
        return attachFallbackChain(popplerRes, fallbackChain.length > 0 ? fallbackChain : undefined);
      }
    } catch (err) {
      rethrowSandboxUnavailable(err);
      if (isPasswordHandlingUnavailable(err, options.password)) {
        // Only qpdf can open the document; falling back would convert an unreadable file.
        throw err;
      }
      if (err instanceof EngineUnavailableError) {
        fallbackChain.push(`native-poppler: ${err.message}`);
        fallbackReason = err.message;
        lastUnavailable = err;
      } else {
        throw err;
      }
    }
  }

  // 4. Native 7-Zip (Archive handling)
  if (plan.sevenZip) {
    try {
      const p7zRes = await convertWithNative7z(input, src, tgt, nativeOptions, originalFilename);
      if (p7zRes) return attachFallbackChain(p7zRes, fallbackChain.length > 0 ? fallbackChain : undefined);
    } catch (err) {
      rethrowSandboxUnavailable(err);
      if (err instanceof EngineUnavailableError) {
        fallbackChain.push(`native-7z: ${err.message}`);
        fallbackReason = err.message;
        lastUnavailable = err;
      } else {
        throw err;
      }
    }
  }

  // 5. In-Repo Pure TS Fallback
  assertInProcessFallbackAllowed(src, tgt, options, lastUnavailable);
  const inputBuffer = readRawInputBuffer(input);
  let internalRes: ConversionResult;
  try {
    options.signal?.throwIfAborted();
    internalRes = await convertFile(inputBuffer, src, tgt, options, originalFilename);
  } catch (err) {
    if (lastUnavailable && RAW_CAMERA_FORMATS.has(src) && isRawFallbackDecodeError(err)) {
      throw new EngineUnavailableError(lastUnavailable.engineName, `${lastUnavailable.reason} (${err.message})`);
    }
    throw err;
  }
  const vfsPayload = Buffer.isBuffer(input) ? undefined : input;
  return internalFallbackResult(internalRes, inProcessOutputPath(tgt, options, vfsPayload), startTime, { reason: fallbackReason, chain: fallbackChain });
}

function isRawFallbackDecodeError(err: unknown): err is Error {
  return err instanceof UnsupportedRawCompressionError || err instanceof InvalidRawSensorError || err instanceof RawEngineRequiredError;
}

function assertInProcessFallbackAllowed(src: string, tgt: string, options: ConversionOptions, lastUnavailable?: EngineUnavailableError): void {
  const ffmpegMediaRoute = options.engine === 'ffmpeg' && isMediaRoutePair(FORMAT_REGISTRY[src]?.category, tgt);
  if (!inProcessAllowed(options) && !ffmpegMediaRoute) {
    if (lastUnavailable) throw lastUnavailable;
    throw new UnsupportedTargetError(`No ${options.engine === undefined ? 'native engine' : `engine '${options.engine}'`} route converts ${src} to ${tgt}`);
  }
  if (isPdfSourceFormat(src) && options.password && isUnservedPasswordRequest(lastUnavailable)) throw lastUnavailable;
  if (options.pdfStandard && (tgt !== 'pdf' || resolvePdfAConformance(options) === null)) {
    throw new UnsupportedOptionError(`Fallback to pure TypeScript engine is forbidden when pdfStandard ('${options.pdfStandard}') is specified`);
  }
}
