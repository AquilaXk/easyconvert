import { describe, expect, it } from 'vitest';
import { CLOSE, CURVE_TO, LINE_TO, MOVE_TO } from '../src/lib/conversions/pdf-content-shapes';
import type { PageShape } from '../src/lib/conversions/document-model/model';
import JSZip from 'jszip';
import { documentToDocx } from '../src/lib/conversions/document-model/docx';
import { PAGE_SHAPE_BATCH_THRESHOLD, wordParagraphShapesXml } from '../src/lib/conversions/document-model/word-shape-batch';

/**
 * A batch of shapes (word-shape-batch.ts) is one drawing to a reader that counts drawings, so it holds shapes of one kind only: boxes, straight
 * lines, polygons and curves of one colour are four batches, not one.
 */

const shapes: PageShape[] = [
  { kind: 'rect', x: 0, y: 0, width: 10, height: 10, fill: '112233', pageRelative: true },
  { kind: 'path', x: 30, y: 0, width: 10, height: 10, fill: '112233', path: [MOVE_TO, 0, 0, LINE_TO, 10, 0, LINE_TO, 5, 10, CLOSE], pageRelative: true },
  { kind: 'rect', x: 60, y: 0, width: 10, height: 10, fill: '112233', pageRelative: true },
  { kind: 'path', x: 0, y: 40, width: 30, height: 0, stroke: '112233', strokeWidthPt: 0.5, path: [MOVE_TO, 0, 0, LINE_TO, 30, 0], pageRelative: true },
  { kind: 'path', x: 0, y: 50, width: 30, height: 0, stroke: '112233', strokeWidthPt: 0.5, path: [MOVE_TO, 0, 0, LINE_TO, 30, 0], pageRelative: true },
  { kind: 'path', x: 0, y: 60, width: 30, height: 10, stroke: '112233', strokeWidthPt: 0.5, path: [MOVE_TO, 0, 0, CURVE_TO, 10, 10, 20, 10, 30, 0], pageRelative: true },
];

describe('batches of page shapes hold one kind', () => {
  it('keeps boxes, polygons, lines and curves of one colour in separate shapes', () => {
    let next = 0;
    const xml = wordParagraphShapesXml(shapes, () => ++next, true);
    // Two boxes share one shape, and so do the two lines; the polygon and the curve have one each.
    expect(xml.match(/<wps:wsp>/g)).toHaveLength(4);
    expect(xml.match(/<a:path /g)).toHaveLength(4);
  });
});

async function documentXml(count: number): Promise<string> {
  const many: PageShape[] = Array.from({ length: count }, (_, index) => ({ kind: 'rect', x: 10 + (index % 50) * 6, y: 10 + Math.floor(index / 50) * 6, width: 4, height: 4, fill: index % 2 === 0 ? 'FF0000' : '0000FF', pageRelative: true }));
  const docx = await documentToDocx({
    sections: [{ columns: 1, blocks: [{ type: 'paragraph', runs: [{ text: 'shapes', bold: false, italic: false, monospace: false }], rtl: false, align: 'left', shapes: many }] }],
    images: [],
    pageWidthPt: 400,
    pageHeightPt: 400,
    margins: { top: 36, right: 36, bottom: 36, left: 36 },
    bodySize: 11,
    bodyFont: 'sans',
    headingSizes: [],
    pageCount: 1,
    pageFlow: true,
  });
  return (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
}

describe('the budget of shapes a Word document keeps one by one', () => {
  it('writes every shape as its own anchor up to the budget and packs them above it', async () => {
    const atBudget = await documentXml(PAGE_SHAPE_BATCH_THRESHOLD);
    expect(atBudget.match(/<wp:anchor\b/g)).toHaveLength(PAGE_SHAPE_BATCH_THRESHOLD);
    expect(atBudget).not.toContain('<wpg:wgp>');
    const above = await documentXml(PAGE_SHAPE_BATCH_THRESHOLD + 1);
    expect(above).toContain('<wpg:wgp>');
    expect(above.match(/<wp:anchor\b/g)).toHaveLength(1);
  });
});
