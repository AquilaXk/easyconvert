import { CLOSE, CURVE_TO, LINE_TO, MOVE_TO, QUADRATIC_TO } from '../pdf-content-shapes';
import type { PageShape } from './model';
import { NS_WPG, NS_WPS, pageShapeContent, pointsToEmu, shapeProperties, wordShapeAnchor } from './shape-xml';

/**
 * Dense DrawingML shape batching and grouping for WordprocessingML (`docx.ts`).
 *
 * When a PDF page holds hundreds or thousands of painted vector primitives (scatter dots,
 * chart ticks, diagram rules, map polygons), emitting each primitive as its own `<wp:anchor>`
 * triggers quadratic `SdrObject`/`SwAnchoredObject` import and layout cost in LibreOffice Writer
 * (`writerfilter/source/dmapper/GraphicHelpers.cxx`, `sw/source/core/layout/`).
 *
 * For dense runs, this module preserves exact paint order and visual appearance while collapsing
 * shapes into far fewer DrawingML objects:
 *  1. Undashed opaque axis-aligned straight line segments (`>= 0.5 pt`, flat/butt cap) normalize
 *     to their exact filled rectangles so rules of varying widths merge into one colour batch.
 *  2. Same-style opaque non-gradient shapes batch together across non-overlapping (or identical
 *     uniform opaque colour) intervening batches using a bounded lookback window (strictly O(N)).
 *  3. Filled batches pack AABB-disjoint shapes into layers (`<a:path>` inside `<a:pathLst>`,
 *     ECMA-376 §20.1.9.15) via a fixed spatial grid so overlapping filled shapes never XOR out
 *     under even-odd filling.
 *  4. Multi-batch runs wrap inside one `<wpg:wgp>` WordprocessingGroup (`[MS-ODRAWXML]` §2.6.2.1)
 *     so an entire page's background shapes occupy a single `<wp:anchor>`.
 */

/**
 * Document-wide page-relative shape count above which every multi-shape page run batches into
 * compound `<a:pathLst>` shapes wrapped in `<wpg:wgp>`. LibreOffice Writer's `SdrPage` and
 * `GraphicZOrderHelper` scale quadratically with total document-wide anchored objects, so a
 * multi-page document with many moderate-size shape pages also needs every multi-shape page batched.
 */
export const PAGE_SHAPE_BATCH_THRESHOLD = 32;
/** Paragraph-relative shape count above which a non-`pageFlow` paragraph's shapes batch. */
export const FLOW_SHAPE_BATCH_THRESHOLD = 512;

/** Minimum stroke width (points) for normalizing an axis-aligned straight rule into its exact filled rectangle (keeps hairline strokes stroked). */
const MIN_RULE_FILL_PT = 0.5;
const AXIS_EPSILON_PT = 0.01;
/** Maximum earlier batches inspected when trying to merge a shape while preserving painter's order. */
const MAX_PAINTER_LOOKBACK = 64;
/** Above this batch size, overlap checks fall back to the batch's aggregate AABB so painter lookback stays O(1). */
const MAX_EXACT_OVERLAP_ITEMS = 64;
/** Maximum shapes combined into one `<wps:wsp>` batch. */
const MAX_SHAPES_PER_BATCH = 4_096;
/** Spatial grid resolution for O(1) disjoint-layer packing inside large filled batches. */
const LAYER_GRID_SIDE = 32;
const LAYER_GRID_THRESHOLD = 32;
const LAYER_MAX_CELLS_PER_SHAPE = 16;
/** Cap on greedy `<a:path>` layers scanned per batch; shapes past the cap emit their own `<a:path>` directly. */
const MAX_PACKED_LAYERS = 32;

interface PaddedBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface StyleBatch {
  key: string | null;
  color: string | null;
  hasFillAndStroke: boolean;
  items: PageShape[];
  boxes: PaddedBox[];
  bounds: PaddedBox;
}

interface EmittedWsp {
  xml: string;
  minEmuX: number;
  minEmuY: number;
  cx: number;
  cy: number;
}

function isFiniteShape(shape: PageShape): boolean {
  return (
    Number.isFinite(shape.x) &&
    Number.isFinite(shape.y) &&
    Number.isFinite(shape.width) &&
    Number.isFinite(shape.height)
  );
}

/** Expands a single undashed opaque axis-aligned stroked segment (`>= 0.5 pt`) into its exact filled rectangle (flat/butt cap). */
function normalizeAxisAlignedRule(shape: PageShape): PageShape {
  if (shape.fill !== undefined || shape.gradient !== undefined || shape.stroke === undefined || shape.dashed || shape.strokeAlpha !== undefined) {
    return shape;
  }
  const strokeWidth = shape.strokeWidthPt ?? 0;
  if (!Number.isFinite(strokeWidth) || strokeWidth < MIN_RULE_FILL_PT || !shape.path || shape.path.length !== 6) {
    return shape;
  }
  if (shape.path[0] !== MOVE_TO || shape.path[3] !== LINE_TO) return shape;
  const x0 = shape.x + shape.path[1];
  const y0 = shape.y + shape.path[2];
  const x1 = shape.x + shape.path[4];
  const y1 = shape.y + shape.path[5];
  if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) return shape;
  const half = strokeWidth / 2;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  if (dy <= AXIS_EPSILON_PT && dx > AXIS_EPSILON_PT) {
    return { kind: 'rect', x: Math.min(x0, x1), y: y0 - half, width: dx, height: strokeWidth, fill: shape.stroke, ...(shape.pageRelative ? { pageRelative: true as const } : {}) };
  }
  if (dx <= AXIS_EPSILON_PT && dy > AXIS_EPSILON_PT) {
    return { kind: 'rect', x: x0 - half, y: Math.min(y0, y1), width: strokeWidth, height: dy, fill: shape.stroke, ...(shape.pageRelative ? { pageRelative: true as const } : {}) };
  }
  return shape;
}

function paddedBoxOf(shape: PageShape): PaddedBox {
  const pad = shape.stroke !== undefined ? Math.max(0, shape.strokeWidthPt ?? 0) / 2 : 0;
  const width = Math.max(0, shape.width);
  const height = Math.max(0, shape.height);
  return { x0: shape.x - pad, y0: shape.y - pad, x1: shape.x + width + pad, y1: shape.y + height + pad };
}

function boxesOverlap(a: PaddedBox, b: PaddedBox): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

function expandBox(target: PaddedBox, add: PaddedBox): void {
  if (add.x0 < target.x0) target.x0 = add.x0;
  if (add.y0 < target.y0) target.y0 = add.y0;
  if (add.x1 > target.x1) target.x1 = add.x1;
  if (add.y1 > target.y1) target.y1 = add.y1;
}

function batchOverlapsBox(batch: StyleBatch, box: PaddedBox): boolean {
  if (!boxesOverlap(batch.bounds, box)) return false;
  if (batch.boxes.length > MAX_EXACT_OVERLAP_ITEMS) return true;
  for (let i = 0; i < batch.boxes.length; i++) {
    if (boxesOverlap(batch.boxes[i], box)) return true;
  }
  return false;
}

/** Uniform opaque colour of a shape when both fill and stroke (if present) paint the exact same solid colour, else null. */
function uniformOpaqueColor(shape: PageShape): string | null {
  if (shape.gradient !== undefined || shape.alpha !== undefined || shape.strokeAlpha !== undefined) return null;
  if (shape.fill !== undefined && shape.stroke === undefined) return shape.fill;
  if (shape.fill === undefined && shape.stroke !== undefined) return shape.stroke;
  if (shape.fill !== undefined && shape.stroke === shape.fill) return shape.fill;
  return null;
}

function styleKeyOf(shape: PageShape): string | null {
  if (!isFiniteShape(shape) || shape.gradient !== undefined || shape.alpha !== undefined || shape.strokeAlpha !== undefined) {
    return null;
  }
  const strokeEmu = shape.stroke === undefined ? '' : String(Math.max(pointsToEmu(shape.strokeWidthPt ?? 0), 1));
  return `${shape.fill ?? ''}|${shape.stroke ?? ''}|${strokeEmu}|${shape.dashed ? '1' : '0'}`;
}

/**
 * Groups shapes into same-style batches while strictly preserving painter's order.
 * Two opaque shapes of the exact same uniform colour commute visually; otherwise a shape never crosses an overlapping earlier batch.
 */
function batchShapesByStyle(rawShapes: readonly PageShape[]): PageShape[][] {
  const batches: StyleBatch[] = [];
  for (let idx = 0; idx < rawShapes.length; idx++) {
    const shape = normalizeAxisAlignedRule(rawShapes[idx]);
    const key = styleKeyOf(shape);
    const color = uniformOpaqueColor(shape);
    const box = paddedBoxOf(shape);
    const hasFillAndStroke = shape.fill !== undefined && shape.stroke !== undefined && shape.fill !== shape.stroke;
    let placed = false;

    if (key !== null) {
      const stop = Math.max(0, batches.length - MAX_PAINTER_LOOKBACK);
      for (let i = batches.length - 1; i >= stop; i--) {
        const batch = batches[i];
        if (batch.key === key && batch.items.length < MAX_SHAPES_PER_BATCH) {
          // Shapes carrying both a fill and a distinct-colour stroke only merge when disjoint so fill-over-stroke layering stays exact.
          if (hasFillAndStroke && batchOverlapsBox(batch, box)) break;
          batch.items.push(shape);
          batch.boxes.push(box);
          expandBox(batch.bounds, box);
          placed = true;
          break;
        }
        if (color !== null && batch.color === color) continue;
        if (batchOverlapsBox(batch, box)) break;
      }
    }

    if (!placed) {
      batches.push({ key, color, hasFillAndStroke, items: [shape], boxes: [box], bounds: { ...box } });
    }
  }
  return batches.map((batch) => batch.items);
}

/** Exact integer-EMU bounding box of a single shape, accounting for all vertices in `path`. */
function shapeEmuExtents(shape: PageShape): { x0: number; y0: number; x1: number; y1: number } {
  const x0 = pointsToEmu(shape.x);
  const y0 = pointsToEmu(shape.y);
  let minX = x0;
  let minY = y0;
  let maxX = pointsToEmu(shape.x + Math.max(0, shape.width));
  let maxY = pointsToEmu(shape.y + Math.max(0, shape.height));
  if (shape.kind === 'path' && shape.path) {
    const path = shape.path;
    let at = 0;
    while (at < path.length) {
      const code = path[at++];
      let pairs = 0;
      if (code === MOVE_TO || code === LINE_TO) pairs = 1;
      else if (code === QUADRATIC_TO) pairs = 2;
      else if (code === CURVE_TO) pairs = 3;
      else if (code === CLOSE) pairs = 0;
      else break;
      for (let p = 0; p < pairs; p++) {
        const px = pointsToEmu(shape.x + path[at++]);
        const py = pointsToEmu(shape.y + path[at++]);
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }
    }
  }
  return { x0: minX, y0: minY, x1: maxX, y1: maxY };
}

function shapeSubpathXml(shape: PageShape, baseX: number, baseY: number): string {
  if (shape.kind === 'rect' || !shape.path) {
    const x0 = pointsToEmu(shape.x) - baseX;
    const y0 = pointsToEmu(shape.y) - baseY;
    const x1 = pointsToEmu(shape.x + Math.max(0, shape.width)) - baseX;
    const y1 = pointsToEmu(shape.y + Math.max(0, shape.height)) - baseY;
    return (
      `<a:moveTo><a:pt x="${x0}" y="${y0}"/></a:moveTo>` +
      `<a:lnTo><a:pt x="${x1}" y="${y0}"/></a:lnTo>` +
      `<a:lnTo><a:pt x="${x1}" y="${y1}"/></a:lnTo>` +
      `<a:lnTo><a:pt x="${x0}" y="${y1}"/></a:lnTo><a:close/>`
    );
  }
  const path = shape.path;
  let out = '';
  let at = 0;
  const pt = (index: number): string => `<a:pt x="${pointsToEmu(shape.x + path[index]) - baseX}" y="${pointsToEmu(shape.y + path[index + 1]) - baseY}"/>`;
  while (at < path.length) {
    const code = path[at++];
    if (code === MOVE_TO) {
      out += `<a:moveTo>${pt(at)}</a:moveTo>`;
      at += 2;
    } else if (code === LINE_TO) {
      out += `<a:lnTo>${pt(at)}</a:lnTo>`;
      at += 2;
    } else if (code === CURVE_TO) {
      out += `<a:cubicBezTo>${pt(at)}${pt(at + 2)}${pt(at + 4)}</a:cubicBezTo>`;
      at += 6;
    } else if (code === QUADRATIC_TO) {
      out += `<a:quadBezTo>${pt(at)}${pt(at + 2)}</a:quadBezTo>`;
      at += 4;
    } else if (code === CLOSE) {
      out += '<a:close/>';
    } else {
      break;
    }
  }
  return out;
}

interface SpatialLayer {
  boxes: PaddedBox[];
  cmds: string[];
  large: PaddedBox[];
  cells: Map<number, PaddedBox[]> | null;
}

function cellRange(box: PaddedBox, originX: number, originY: number, invW: number, invH: number): [number, number, number, number] {
  const gx0 = Math.max(0, Math.min(LAYER_GRID_SIDE - 1, Math.floor((box.x0 - originX) * invW)));
  const gy0 = Math.max(0, Math.min(LAYER_GRID_SIDE - 1, Math.floor((box.y0 - originY) * invH)));
  const gx1 = Math.max(0, Math.min(LAYER_GRID_SIDE - 1, Math.floor((box.x1 - originX) * invW)));
  const gy1 = Math.max(0, Math.min(LAYER_GRID_SIDE - 1, Math.floor((box.y1 - originY) * invH)));
  return [gx0, gy0, gx1, gy1];
}

function layerOverlaps(layer: SpatialLayer, box: PaddedBox, range: [number, number, number, number] | null): boolean {
  if (!layer.cells || !range) {
    for (let i = 0; i < layer.boxes.length; i++) {
      if (boxesOverlap(layer.boxes[i], box)) return true;
    }
    return false;
  }
  for (let i = 0; i < layer.large.length; i++) {
    if (boxesOverlap(layer.large[i], box)) return true;
  }
  const [gx0, gy0, gx1, gy1] = range;
  for (let gy = gy0; gy <= gy1; gy++) {
    const row = gy * LAYER_GRID_SIDE;
    for (let gx = gx0; gx <= gx1; gx++) {
      const bucket = layer.cells.get(row + gx);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        if (boxesOverlap(bucket[i], box)) return true;
      }
    }
  }
  return false;
}

function addBoxToLayer(layer: SpatialLayer, box: PaddedBox, cmd: string, range: [number, number, number, number] | null): void {
  layer.boxes.push(box);
  layer.cmds.push(cmd);
  if (!layer.cells || !range) return;
  const [gx0, gy0, gx1, gy1] = range;
  if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) > LAYER_MAX_CELLS_PER_SHAPE) {
    layer.large.push(box);
    return;
  }
  for (let gy = gy0; gy <= gy1; gy++) {
    const row = gy * LAYER_GRID_SIDE;
    for (let gx = gx0; gx <= gx1; gx++) {
      const key = row + gx;
      const bucket = layer.cells.get(key);
      if (bucket) bucket.push(box);
      else layer.cells.set(key, [box]);
    }
  }
}

/**
 * Packs a batch's shapes into `<a:path>` elements inside `<a:pathLst>`:
 *  - Stroke-only batches share one `<a:path fill="none">` (strokes never XOR).
 *  - Filled batches pack AABB-disjoint shapes into each `<a:path>` so overlapping fills paint
 *    in separate `<a:path>` elements and never punch even-odd XOR holes.
 */
function buildPathListXml(batch: readonly PageShape[], baseX: number, baseY: number, cx: number, cy: number): string {
  if (batch[0].fill === undefined) {
    const cmds = batch.map((shape) => shapeSubpathXml(shape, baseX, baseY)).join('');
    return `<a:path w="${cx}" h="${cy}" fill="none">${cmds}</a:path>`;
  }

  const boxes = batch.map(paddedBoxOf);
  let minX = boxes[0].x0;
  let minY = boxes[0].y0;
  let maxX = boxes[0].x1;
  let maxY = boxes[0].y1;
  for (let i = 1; i < boxes.length; i++) {
    if (boxes[i].x0 < minX) minX = boxes[i].x0;
    if (boxes[i].y0 < minY) minY = boxes[i].y0;
    if (boxes[i].x1 > maxX) maxX = boxes[i].x1;
    if (boxes[i].y1 > maxY) maxY = boxes[i].y1;
  }
  const useGrid = batch.length > LAYER_GRID_THRESHOLD && maxX > minX && maxY > minY;
  const invW = useGrid ? LAYER_GRID_SIDE / (maxX - minX) : 0;
  const invH = useGrid ? LAYER_GRID_SIDE / (maxY - minY) : 0;

  const layers: SpatialLayer[] = [];
  const overflowPaths: string[] = [];

  for (let i = 0; i < batch.length; i++) {
    const box = boxes[i];
    const cmd = shapeSubpathXml(batch[i], baseX, baseY);
    const range = useGrid ? cellRange(box, minX, minY, invW, invH) : null;
    let placed = false;
    for (let li = 0; li < layers.length; li++) {
      if (!layerOverlaps(layers[li], box, range)) {
        addBoxToLayer(layers[li], box, cmd, range);
        placed = true;
        break;
      }
    }
    if (!placed) {
      if (layers.length < MAX_PACKED_LAYERS) {
        const layer: SpatialLayer = { boxes: [], cmds: [], large: [], cells: useGrid ? new Map() : null };
        addBoxToLayer(layer, box, cmd, range);
        layers.push(layer);
      } else {
        overflowPaths.push(`<a:path w="${cx}" h="${cy}">${cmd}</a:path>`);
      }
    }
  }

  return layers.map((layer) => `<a:path w="${cx}" h="${cy}">${layer.cmds.join('')}</a:path>`).join('') + overflowPaths.join('');
}

function emitBatchWsp(batch: readonly PageShape[], groupOriginX: number, groupOriginY: number, inGroup: boolean, z: number): EmittedWsp {
  if (batch.length === 1) {
    const shape = batch[0];
    const ext = shapeEmuExtents(shape);
    const cx = Math.max(ext.x1 - ext.x0, 1);
    const cy = Math.max(ext.y1 - ext.y0, 1);
    const scale = inGroup
      ? { x: (pt: number) => pointsToEmu(shape.x + pt) - groupOriginX, y: (pt: number) => pointsToEmu(shape.y + pt) - groupOriginY, length: pointsToEmu }
      : { x: () => 0, y: () => 0, length: pointsToEmu };
    const spPr = shapeProperties(pageShapeContent(shape, z), scale, 'wps:spPr');
    return { xml: `<wps:wsp><wps:cNvSpPr/>${spPr}<wps:bodyPr/></wps:wsp>`, minEmuX: ext.x0, minEmuY: ext.y0, cx, cy };
  }

  let minEmuX = Number.POSITIVE_INFINITY;
  let minEmuY = Number.POSITIVE_INFINITY;
  let maxEmuX = Number.NEGATIVE_INFINITY;
  let maxEmuY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < batch.length; i++) {
    const ext = shapeEmuExtents(batch[i]);
    if (ext.x0 < minEmuX) minEmuX = ext.x0;
    if (ext.y0 < minEmuY) minEmuY = ext.y0;
    if (ext.x1 > maxEmuX) maxEmuX = ext.x1;
    if (ext.y1 > maxEmuY) maxEmuY = ext.y1;
  }
  const cx = Math.max(maxEmuX - minEmuX, 1);
  const cy = Math.max(maxEmuY - minEmuY, 1);
  const offX = inGroup ? minEmuX - groupOriginX : 0;
  const offY = inGroup ? minEmuY - groupOriginY : 0;

  const first = batch[0];
  const pathList = buildPathListXml(batch, minEmuX, minEmuY, cx, cy);
  const fillXml = first.fill === undefined ? '<a:noFill/>' : `<a:solidFill><a:srgbClr val="${first.fill}"/></a:solidFill>`;
  const dashXml = first.dashed ? '<a:prstDash val="dash"/>' : '';
  const lineXml =
    first.stroke === undefined
      ? '<a:ln><a:noFill/></a:ln>'
      : `<a:ln w="${Math.max(pointsToEmu(first.strokeWidthPt ?? 0), 1)}"><a:solidFill><a:srgbClr val="${first.stroke}"/></a:solidFill>${dashXml}</a:ln>`;
  const xml =
    `<wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="${offX}" y="${offY}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:pathLst>${pathList}</a:pathLst></a:custGeom>` +
    `${fillXml}${lineXml}</wps:spPr><wps:bodyPr/></wps:wsp>`;
  return { xml, minEmuX, minEmuY, cx, cy };
}

interface AnchorSpec {
  drawingId: number;
  name: string;
  xEmu: number;
  yEmu: number;
  cx: number;
  cy: number;
  pageRelative: boolean;
  graphicUri: string;
  graphicBody: string;
}

function wrapAnchor(spec: AnchorSpec): string {
  return (
    `<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${spec.drawingId}" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1">` +
    '<wp:simplePos x="0" y="0"/>' +
    `<wp:positionH relativeFrom="page"><wp:posOffset>${spec.xEmu}</wp:posOffset></wp:positionH>` +
    `<wp:positionV relativeFrom="${spec.pageRelative ? 'page' : 'paragraph'}"><wp:posOffset>${spec.yEmu}</wp:posOffset></wp:positionV>` +
    `<wp:extent cx="${spec.cx}" cy="${spec.cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>` +
    `<wp:docPr id="${spec.drawingId}" name="${spec.name}"/><wp:cNvGraphicFramePr/>` +
    `<a:graphic><a:graphicData uri="${spec.graphicUri}">${spec.graphicBody}</a:graphicData></a:graphic>` +
    '</wp:anchor></w:drawing></w:r>'
  );
}

function emitDenseRun(run: readonly PageShape[], pageRelative: boolean, nextDrawingId: () => number): string {
  const valid = run.filter(isFiniteShape);
  if (valid.length === 0) return '';
  const batches = batchShapesByStyle(valid);
  if (batches.length === 1) {
    const id = nextDrawingId();
    const emitted = emitBatchWsp(batches[0], 0, 0, false, id);
    return wrapAnchor({
      drawingId: id,
      name: `Shape ${id}`,
      xEmu: emitted.minEmuX,
      yEmu: emitted.minEmuY,
      cx: emitted.cx,
      cy: emitted.cy,
      pageRelative,
      graphicUri: NS_WPS,
      graphicBody: emitted.xml,
    });
  }

  let minEmuX = Number.POSITIVE_INFINITY;
  let minEmuY = Number.POSITIVE_INFINITY;
  let maxEmuX = Number.NEGATIVE_INFINITY;
  let maxEmuY = Number.NEGATIVE_INFINITY;
  for (let b = 0; b < batches.length; b++) {
    const items = batches[b];
    for (let i = 0; i < items.length; i++) {
      const ext = shapeEmuExtents(items[i]);
      if (ext.x0 < minEmuX) minEmuX = ext.x0;
      if (ext.y0 < minEmuY) minEmuY = ext.y0;
      if (ext.x1 > maxEmuX) maxEmuX = ext.x1;
      if (ext.y1 > maxEmuY) maxEmuY = ext.y1;
    }
  }
  const cx = Math.max(maxEmuX - minEmuX, 1);
  const cy = Math.max(maxEmuY - minEmuY, 1);
  const groupId = nextDrawingId();
  const children = batches.map((batch, index) => emitBatchWsp(batch, minEmuX, minEmuY, true, groupId + index).xml).join('');
  const groupXml =
    `<wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/>` +
    `<a:chOff x="0" y="0"/><a:chExt cx="${cx}" cy="${cy}"/></a:xfrm></wpg:grpSpPr>${children}</wpg:wgp>`;
  return wrapAnchor({
    drawingId: groupId,
    name: `ShapeGroup ${groupId}`,
    xEmu: minEmuX,
    yEmu: minEmuY,
    cx,
    cy,
    pageRelative,
    graphicUri: NS_WPG,
    graphicBody: groupXml,
  });
}

/**
 * Serializes all background shapes attached to one WordprocessingML paragraph.
 * When `batchPageShapes` is true (document exceeds `PAGE_SHAPE_BATCH_THRESHOLD` page-relative shapes),
 * every run of two or more page-relative shapes batches into painter-order-preserving `<a:custGeom><a:pathLst>`
 * shapes wrapped in a `<wpg:wgp>` group; sparse documents stay individual `<wp:anchor>` shapes for direct editing.
 */
export function wordParagraphShapesXml(shapes: readonly PageShape[], nextDrawingId: () => number, batchPageShapes = false): string {
  if (shapes.length === 0) return '';
  let xml = '';
  let start = 0;
  while (start < shapes.length) {
    const pageRelative = shapes[start].pageRelative === true;
    let end = start + 1;
    while (end < shapes.length && (shapes[end].pageRelative === true) === pageRelative) end++;
    const run = start === 0 && end === shapes.length ? shapes : shapes.slice(start, end);
    const shouldBatch = pageRelative
      ? (batchPageShapes && run.length > 1) || run.length > PAGE_SHAPE_BATCH_THRESHOLD
      : run.length > FLOW_SHAPE_BATCH_THRESHOLD;
    if (shouldBatch) {
      xml += emitDenseRun(run, pageRelative, nextDrawingId);
    } else {
      for (let i = 0; i < run.length; i++) xml += wordShapeAnchor(run[i], nextDrawingId());
    }
    start = end;
  }
  return xml;
}
