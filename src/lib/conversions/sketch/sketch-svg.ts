import { PayloadLimitError, UnprocessableCadInputError } from '../../types';
import { reportConversionWarning } from '../conversion-warnings';
import { colourHex } from './sketch-colour';
import { applyMatrix, emptyExtent, extentIsEmpty, includePoint, includeSubpath, type Extent } from './sketch-geometry';
import { PictureBudget, prepareSketchPicture, type SketchPicture } from './sketch-image';
import { MAX_SVG_INPUT_CHARS } from '../svg-xml';
import { MAX_SKETCH_PAGE_SIDE } from './sketch-limits';
import {
  SK_CUBIC,
  type SkArrow,
  type SkDrawing,
  type SkGroupNode,
  type SkImageNode,
  type SkLayer,
  type SkNode,
  type SkPage,
  type SkShapeNode,
  type SkSubpath,
} from './sketch-model';
import { fillPaint, firstColour, lineColour, lineWidthOf, strokeAttributes } from './sketch-paint';
import { num, SvgSheet, type Placement } from './sketch-sheet';
import { textBox, textElement } from './sketch-text';

/** The gap between two pages of an sK1 drawing laid side by side on one sheet. */
const PAGE_GAP = 30;
/** CSS pixels (1/96 inch) in a point (1/72 inch). */
const PIXELS_PER_POINT = 96 / 72;
const MIN_ARROW_SCALE = 1;
const POINT_PAIR = 2;
const CUBIC_VALUES = 6;

type Pictures = ReadonlyMap<SkImageNode, SketchPicture>;

interface Walk {
  sheet: SvgSheet;
  pictures: Pictures;
  losses: Set<string>;
}

// ---- geometry of a page ----

function* nodesOf(layers: readonly SkLayer[]): Generator<SkNode> {
  const stack: SkNode[] = [];
  for (const layer of layers) for (let i = layer.children.length - 1; i >= 0; i--) stack.push(layer.children[i]);
  while (stack.length > 0) {
    const node = stack.pop() as SkNode;
    yield node;
    if (node.kind === 'group') for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
  }
}

function pictureCorners(node: SkImageNode, picture: SketchPicture): Array<[number, number]> {
  return [
    applyMatrix(node.trafo, 0, 0),
    applyMatrix(node.trafo, picture.width, 0),
    applyMatrix(node.trafo, picture.width, picture.height),
    applyMatrix(node.trafo, 0, picture.height),
  ];
}

/** The extent of what a page draws, with half of each line's width added, for a drawing that states no page size. */
function contentExtent(layers: readonly SkLayer[], pictures: Pictures): Extent {
  const extent = emptyExtent();
  for (const node of nodesOf(layers)) {
    if (node.kind === 'shape') {
      const own = emptyExtent();
      for (const path of node.subpaths) includeSubpath(own, path);
      if (extentIsEmpty(own)) continue;
      const reach = lineColour(node.style) ? lineWidthOf(node.style) / 2 : 0;
      includePoint(extent, own.minX - reach, own.minY - reach);
      includePoint(extent, own.maxX + reach, own.maxY + reach);
    } else if (node.kind === 'text') {
      for (const [x, y] of textBox(node)) includePoint(extent, ...applyMatrix(node.trafo, x, y));
    } else if (node.kind === 'image') {
      const picture = pictures.get(node);
      if (picture) for (const [x, y] of pictureCorners(node, picture)) includePoint(extent, x, y);
    }
  }
  return extent;
}

interface PageFrame {
  page: SkPage;
  layers: SkLayer[];
  width: number;
  height: number;
  originX: number;
  originY: number;
}

function frameOf(drawing: SkDrawing, page: SkPage, pictures: Pictures): PageFrame {
  const layers = [...drawing.masterLayers, ...page.layers].filter((layer) => layer.visible);
  if (page.width > 0 && page.height > 0) return { page, layers, width: page.width, height: page.height, originX: 0, originY: 0 };
  const extent = contentExtent(layers, pictures);
  if (extentIsEmpty(extent)) return { page, layers, width: 0, height: 0, originX: 0, originY: 0 };
  return { page, layers, width: extent.maxX - extent.minX, height: extent.maxY - extent.minY, originX: extent.minX, originY: extent.minY };
}

// ---- nodes ----

function arrowEndpoint(path: SkSubpath, atEnd: boolean): { point: [number, number]; from: [number, number] } | null {
  const coords: Array<[number, number]> = [];
  let at = 0;
  for (const op of path.ops) {
    const size = op === SK_CUBIC ? CUBIC_VALUES : POINT_PAIR;
    for (let k = 0; k < size; k += POINT_PAIR) coords.push([path.pts[at + k], path.pts[at + k + 1]]);
    at += size;
  }
  if (coords.length < POINT_PAIR) return null;
  const ordered = atEnd ? coords.slice().reverse() : coords;
  const point = ordered[0];
  const from = ordered.find((candidate) => candidate[0] !== point[0] || candidate[1] !== point[1]);
  return from ? { point, from } : null;
}

function arrowElement(walk: Walk, arrow: SkArrow, path: SkSubpath, atEnd: boolean, shape: SkShapeNode): string | null {
  const end = arrowEndpoint(path, atEnd);
  const colour = lineColour(shape.style);
  if (!end || !colour) return null;
  const angle = Math.atan2(end.point[1] - end.from[1], end.point[0] - end.from[0]);
  const scale = Math.max(shape.style.lineWidth ?? 0, MIN_ARROW_SCALE);
  const cos = Math.cos(angle) * scale;
  const sin = Math.sin(angle) * scale;
  const place = (x: number, y: number): string => walk.sheet.point(end.point[0] + x * cos - y * sin, end.point[1] + x * sin + y * cos);
  const parts = arrow.nodes.map((node, i) => {
    if (i === 0) return `M${place(node[0], node[1])}`;
    if (node.length === CUBIC_VALUES) return `C${place(node[0], node[1])} ${place(node[2], node[3])} ${place(node[4], node[5])}`;
    return `L${place(node[0], node[1])}`;
  });
  if (arrow.closed) return `<path d="${parts.join('')}Z" fill="${colourHex(colour)}" stroke="none"/>`;
  return `<path d="${parts.join('')}" fill="none" stroke="${colourHex(colour)}" stroke-width="${num(lineWidthOf(shape.style))}"/>`;
}

function arrowElements(walk: Walk, node: SkShapeNode): string[] {
  const out: string[] = [];
  const { arrowStart, arrowEnd } = node.style;
  if (!arrowStart && !arrowEnd) return out;
  for (const path of node.subpaths) {
    if (path.closed || path.ops.length < 2) continue;
    for (const [arrow, atEnd] of [[arrowStart, false], [arrowEnd, true]] as const) {
      const element = arrow ? arrowElement(walk, arrow, path, atEnd, node) : null;
      if (element) out.push(element);
    }
  }
  return out;
}

/** Strokes drawn over a conical or hatched fill: the same outline, unfilled. */
function overStroke(walk: Walk, node: SkShapeNode): string | null {
  if (lineColour(node.style) === null) return null;
  return `<path d="${walk.sheet.pathData(node.subpaths)}" fill="none"${strokeAttributes(walk.sheet, node.style)}/>`;
}

function renderShape(walk: Walk, node: SkShapeNode, out: string[]): void {
  const paint = fillPaint(walk.sheet, node);
  out.push(...paint.under);
  const stroked = lineColour(node.style) !== null;
  const filled = paint.attributes !== ' fill="none"';
  if (filled || (stroked && paint.under.length === 0)) {
    out.push(`<path d="${walk.sheet.pathData(node.subpaths)}"${paint.attributes} fill-rule="evenodd"${strokeAttributes(walk.sheet, node.style)}/>`);
  } else if (stroked) {
    const stroke = overStroke(walk, node);
    if (stroke) out.push(stroke);
  }
  out.push(...arrowElements(walk, node));
}

function renderImage(walk: Walk, node: SkImageNode, out: string[]): void {
  if (walk.sheet.geometryOnly) {
    walk.losses.add('pictures are left out, as the target holds no bitmaps');
    return;
  }
  const picture = walk.pictures.get(node);
  if (!picture) {
    walk.losses.add('a picture that is not a PNG, a JPEG or a Netpbm file was left out');
    return;
  }
  const [a, b, c, d, e, f] = node.trafo;
  const place = walk.sheet.placement;
  // The picture's rows run down from local y = height; the matrix maps its pixel space (y down) through the file's onto the sheet.
  const matrix = [a, -b, -c, d, e + c * picture.height - place.originX + place.offsetX, place.offsetY + place.height + place.originY - (f + d * picture.height)];
  out.push(
    `<image transform="matrix(${matrix.map(num).join(' ')})" width="${picture.width}" height="${picture.height}" preserveAspectRatio="none" xlink:href="${picture.href}"/>`
  );
}

/** The outlines of a mask: the paths of the shapes it holds, or of the shapes inside it when it is a group. */
function maskPaths(sheet: SvgSheet, node: SkNode): string[] {
  if (node.kind === 'shape') return [sheet.pathData(node.subpaths)];
  if (node.kind === 'group') return node.children.flatMap((child) => maskPaths(sheet, child));
  return [];
}

function renderGroup(walk: Walk, node: SkGroupNode, out: string[]): void {
  if (!node.masked) {
    const inner: string[] = [];
    for (const child of node.children) renderNode(walk, child, inner);
    if (inner.length > 0) out.push(`<g>${inner.join('')}</g>`);
    return;
  }
  const [mask, ...rest] = node.children;
  const outlines = maskPaths(walk.sheet, mask).filter((d) => d !== '');
  const inner: string[] = [];
  for (const child of rest) renderNode(walk, child, inner);
  if (inner.length === 0) return;
  if (outlines.length === 0) {
    walk.losses.add('a mask with no outline was drawn as no mask');
    out.push(`<g>${inner.join('')}</g>`);
    return;
  }
  const id = walk.sheet.nextId('m');
  walk.sheet.defs.push(`<clipPath id="${id}">${outlines.map((d) => `<path d="${d}" clip-rule="evenodd"/>`).join('')}</clipPath>`);
  out.push(`<g clip-path="url(#${id})">${inner.join('')}</g>`);
}

function renderNode(walk: Walk, node: SkNode, out: string[]): void {
  if (node.kind === 'shape') renderShape(walk, node, out);
  else if (node.kind === 'group') renderGroup(walk, node, out);
  else if (node.kind === 'image') renderImage(walk, node, out);
  else {
    const element = textElement(walk.sheet, node);
    if (element) out.push(element);
  }
}

function renderPage(walk: Walk, frame: PageFrame, placement: Placement): string {
  walk.sheet.placement = placement;
  const body: string[] = [];
  for (const layer of frame.layers) {
    const inner: string[] = [];
    for (const node of layer.children) renderNode(walk, node, inner);
    if (inner.length > 0) body.push(`<g>${inner.join('')}</g>`);
  }
  return body.join('');
}

// ---- the sheet ----

async function preparePictures(drawing: SkDrawing): Promise<Map<SkImageNode, SketchPicture>> {
  const budget = new PictureBudget();
  const pictures = new Map<SkImageNode, SketchPicture>();
  const byBytes = new Map<Buffer, SketchPicture | null>();
  const layers = [...drawing.masterLayers, ...drawing.pages.flatMap((page) => page.layers)];
  for (const node of nodesOf(layers)) {
    if (node.kind !== 'image') continue;
    if (!byBytes.has(node.bytes)) byBytes.set(node.bytes, await prepareSketchPicture(node.bytes, budget));
    const picture = byBytes.get(node.bytes);
    if (picture) pictures.set(node, picture);
  }
  return pictures;
}

function xmlns(): string {
  return 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
}

/** The SVG of a drawing: each page on its own part of one sheet (side by side, in file order), the file's points as SVG user units. */
export interface SketchSvgOptions {
  /** For a target that writes outlines and no paint (DXF): gradients are solid, colours opaque and pictures left out. */
  geometryOnly?: boolean;
  /** For a target that cannot hold transparency (PostScript): a white page behind the drawing. */
  paper?: boolean;
  /**
   * The unit the sheet is sized in: `user` (a point of the drawing is one unit, as every other target reads an SVG), `px` for a metafile, whose
   * size is in pixels of 1/96 inch (a point is 4/3 pixel), or `pt` for a vector PDF, whose renderer reads the size as a length.
   */
  sheetUnit?: 'user' | 'px' | 'pt';
}

export async function sketchDrawingToSvg(drawing: SkDrawing, options: SketchSvgOptions = {}): Promise<string> {
  const pictures = options.geometryOnly ? new Map<SkImageNode, SketchPicture>() : await preparePictures(drawing);
  const frames = drawing.pages.map((page) => frameOf(drawing, page, pictures)).filter((frame) => frame.width > 0 && frame.height > 0);
  if (frames.length === 0) {
    throw new UnprocessableCadInputError('The drawing has no page and draws nothing, so there is nothing to convert.');
  }
  const walk: Walk = { sheet: new SvgSheet(options.geometryOnly === true), pictures, losses: drawing.losses };
  const tooLarge = frames.some((frame) => frame.width > MAX_SKETCH_PAGE_SIDE || frame.height > MAX_SKETCH_PAGE_SIDE);
  if (tooLarge) throw new UnprocessableCadInputError(`A page of the drawing is larger than ${MAX_SKETCH_PAGE_SIDE} points on a side.`);
  let offsetX = 0;
  const pages: string[] = [];
  for (const frame of frames) {
    const placement: Placement = { originX: frame.originX, originY: frame.originY, offsetX, offsetY: 0, height: frame.height };
    const content = renderPage(walk, frame, placement);
    const clip = frames.length > 1 ? walk.sheet.nextId('p') : null;
    if (clip) walk.sheet.defs.push(`<clipPath id="${clip}"><rect x="${num(offsetX)}" y="0" width="${num(frame.width)}" height="${num(frame.height)}"/></clipPath>`);
    pages.push(clip ? `<g clip-path="url(#${clip})">${content}</g>` : content);
    offsetX += frame.width + PAGE_GAP;
  }
  if (frames.length > 1) walk.losses.add('the pages are drawn side by side on one sheet');
  for (const loss of walk.losses) reportConversionWarning(`Sketch drawing: ${loss}.`);
  const width = offsetX - PAGE_GAP;
  const height = Math.max(...frames.map((frame) => frame.height));
  const paper = options.paper ? `<rect width="${num(width)}" height="${num(height)}" fill="#ffffff"/>` : '';
  const defs = walk.sheet.defs.length > 0 ? `<defs>${walk.sheet.defs.join('')}</defs>` : '';
  const unit = options.sheetUnit ?? 'user';
  const sheetScale = unit === 'px' ? PIXELS_PER_POINT : 1;
  const suffix = unit === 'pt' ? 'pt' : '';
  const svg = `<svg ${xmlns()} width="${num(width * sheetScale)}${suffix}" height="${num(height * sheetScale)}${suffix}" viewBox="0 0 ${num(width)} ${num(height)}">${defs}${paper}${pages.join('')}</svg>`;
  if (svg.length > MAX_SVG_INPUT_CHARS) throw new PayloadLimitError(`The drawing draws more than the ${MAX_SVG_INPUT_CHARS}-character SVG it is converted through allows.`);
  return svg;
}
