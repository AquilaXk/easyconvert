import PDFDocument from 'pdfkit';
import { configurePdfKitFontFallback, renderSafePdfText } from './office';
import { reportConversionWarning } from './conversion-warnings';
import { entityInk, figureCommands, geometryCommands, gouraudParts, HAIRLINE_PT, MARKER_HALF_SIZE_PT, sheetPage, toPage, type ColoredPart, type PathCommand, type SheetPage } from './cad-dwf-paths';
import { imageToPng } from './cad-dwf-images';
import type { NormalizedClip, NormalizedEntity, NormalizedSheet } from './vendor/ezdwf/normalized';

/**
 * The sheets of a DWF file as one vector PDF, a page for each sheet at the size of its paper: the paths, fills, text and pictures of the file with
 * its colours and pen widths (entry 523 of docs/policy-decisions.md).
 */

const MIN_PAGE_PT = 1;
/** PDF limits the page to this side in points (the 14,400 of the specification). */
const MAX_PAGE_PT = 14_400;

function pathOn(doc: PDFKit.PDFDocument, commands: readonly PathCommand[], page: SheetPage): void {
  const map = (x: number, y: number): [number, number] => {
    const point = toPage(page, { x, y });
    return [point.x, point.y];
  };
  for (const command of commands) {
    switch (command.op) {
      case 'M':
        doc.moveTo(...map(command.x, command.y));
        break;
      case 'L':
        doc.lineTo(...map(command.x, command.y));
        break;
      case 'C':
        doc.bezierCurveTo(...map(command.x1, command.y1), ...map(command.x2, command.y2), ...map(command.x, command.y));
        break;
      case 'Z':
        doc.closePath();
        break;
    }
  }
}

function clipTo(doc: PDFKit.PDFDocument, clip: NormalizedClip, page: SheetPage): void {
  pathOn(doc, figureCommands(clip.figures), page);
  doc.clip(clip.fillRule === 'nonzero' ? 'nonzero' : 'evenodd');
}

function drawPath(doc: PDFKit.PDFDocument, commands: readonly PathCommand[], entity: NormalizedEntity, page: SheetPage): void {
  const ink = entityInk(entity, page);
  if (ink.fill === null && ink.stroke === null) return;
  pathOn(doc, commands, page);
  if (ink.fill !== null && ink.stroke !== null) {
    doc.fillColor([...ink.fill.color]).fillOpacity(ink.fill.alpha).strokeColor([...ink.stroke.color]).strokeOpacity(ink.stroke.alpha);
    applyStroke(doc, ink.stroke, entity);
    doc.fillAndStroke(ink.fill.evenOdd ? 'evenodd' : 'nonzero');
  } else if (ink.fill !== null) {
    doc.fillColor([...ink.fill.color]).fillOpacity(ink.fill.alpha).fill(ink.fill.evenOdd ? 'evenodd' : 'nonzero');
  } else if (ink.stroke !== null) {
    doc.strokeColor([...ink.stroke.color]).strokeOpacity(ink.stroke.alpha);
    applyStroke(doc, ink.stroke, entity);
    doc.stroke();
  }
}

function drawGouraudPart(doc: PDFKit.PDFDocument, part: ColoredPart, entity: NormalizedEntity, page: SheetPage): void {
  pathOn(doc, part.commands, page);
  const opacity = part.alpha * entity.style.opacity;
  if (part.filled) {
    doc.fillColor([...part.color]).fillOpacity(opacity).strokeColor([...part.color]).strokeOpacity(opacity).lineWidth(0.3).fillAndStroke('nonzero');
  } else {
    doc.strokeColor([...part.color]).strokeOpacity(opacity).lineWidth(Math.max(entityInk(entity, page).stroke?.width ?? 0, HAIRLINE_PT)).undash().stroke();
  }
}

function applyStroke(doc: PDFKit.PDFDocument, stroke: NonNullable<ReturnType<typeof entityInk>['stroke']>, entity: NormalizedEntity): void {
  const width = entity.geometry.kind === 'polymarker' ? Math.max(stroke.width, MARKER_HALF_SIZE_PT) : stroke.width;
  doc.lineWidth(width).lineCap(stroke.cap).lineJoin(stroke.join);
  if (stroke.dash.length > 0) doc.dash(stroke.dash[0], { space: stroke.dash[1] ?? stroke.dash[0] });
  else doc.undash();
}

function drawText(doc: PDFKit.PDFDocument, entity: NormalizedEntity, page: SheetPage, hasUnicodeFont: boolean): void {
  if (entity.geometry.kind !== 'text' || entity.geometry.text === '') return;
  const size = (entity.style.fontHeight ?? 0) * page.scale;
  if (!(size > 0)) return;
  const at = toPage(page, entity.geometry.position);
  const ink = entityInk(entity, page);
  const color = (ink.fill ?? ink.stroke)?.color ?? [0, 0, 0];
  doc.save();
  doc.fillColor([...color]).fillOpacity((ink.fill ?? ink.stroke)?.alpha ?? 1).fontSize(size);
  doc.translate(at.x, at.y);
  const rotation = entity.style.fontRotationDegrees ?? 0;
  if (Math.abs(rotation) > 1e-6) doc.rotate(-rotation);
  try {
    renderSafePdfText(doc, entity.geometry.text, hasUnicodeFont, { lineBreak: false, baseline: 'alphabetic' }, 0, 0);
  } catch {
    reportConversionWarning('Text of the sheet that no installed font can draw is left out of the PDF.');
  }
  doc.restore();
}

async function drawImage(doc: PDFKit.PDFDocument, entity: NormalizedEntity, page: SheetPage): Promise<void> {
  if (entity.geometry.kind !== 'image') return;
  const png = await imageToPng(entity.geometry.image);
  if (png === null) return;
  const first = toPage(page, entity.geometry.image.min);
  const second = toPage(page, entity.geometry.image.max);
  doc.image(png, Math.min(first.x, second.x), Math.min(first.y, second.y), { width: Math.abs(second.x - first.x), height: Math.abs(second.y - first.y) });
}

async function drawEntity(doc: PDFKit.PDFDocument, entity: NormalizedEntity, page: SheetPage, hasUnicodeFont: boolean): Promise<void> {
  if (!entity.style.visible) return;
  const clips = [...entity.clips, ...entity.localClips];
  if (clips.length > 0) {
    doc.save();
    for (const clip of clips) clipTo(doc, clip, page);
  }
  const geometry = entity.geometry;
  if (geometry.kind === 'text') {
    if (entity.glyphOutline !== null) {
      drawPath(doc, figureCommands(entity.glyphOutline), { ...entity, geometry: { kind: 'path', fillRule: 'nonzero', figures: entity.glyphOutline } }, page);
    } else {
      drawText(doc, entity, page, hasUnicodeFont);
    }
  } else if (geometry.kind === 'image') {
    await drawImage(doc, entity, page);
  } else if (gouraudParts(geometry) !== null) {
    for (const part of gouraudParts(geometry) as ColoredPart[]) drawGouraudPart(doc, part, entity, page);
  } else {
    const commands = geometryCommands(geometry);
    if (commands !== null && commands.length > 0) drawPath(doc, commands, entity, page);
  }
  if (clips.length > 0) doc.restore();
}

function pageSizeOf(page: SheetPage): [number, number] {
  const clamp = (value: number): number => Math.min(MAX_PAGE_PT, Math.max(MIN_PAGE_PT, value));
  return [clamp(page.widthPt), clamp(page.heightPt)];
}

/** The PDF of the sheets, in the order given; a sheet whose paper is over the page size limit of the format is drawn smaller. */
export async function sheetsToPdf(sheets: readonly NormalizedSheet[]): Promise<Buffer> {
  const first = sheetPage(sheets[0]);
  const doc = new PDFDocument({ size: pageSizeOf(first), margin: 0, autoFirstPage: false });
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const fallback = configurePdfKitFontFallback(doc);
  for (const sheet of sheets) {
    const page = sheetPage(sheet);
    const [width, height] = pageSizeOf(page);
    doc.addPage({ size: [width, height], margin: 0 });
    const shrink = Math.min(1, width / Math.max(page.widthPt, 1), height / Math.max(page.heightPt, 1));
    doc.save();
    doc.rect(0, 0, width, height).fill([...page.background]);
    if (shrink < 1) doc.scale(shrink);
    for (const entity of sheet.entities) await drawEntity(doc, entity, page, fallback.hasUnicodeFont);
    doc.restore();
  }
  doc.end();
  return finished;
}
