import { describe, expect, it } from 'vitest';
import { layoutPdf, layoutPdfPages } from '../src/lib/conversions/pdf-layout';
import type { PdfContentFont, PdfContentItem, PdfPageContent } from '../src/lib/conversions/pdf-text-types';

/**
 * The numerators, the bars' neighbours and the denominators of an equation set in rows stand closer than a line (0.67 em here), so a stream
 * table of them has rows of exact height that cut the lines of its cells (`govdocs1-002166` page 12, `002384`, `004657`, `004679`). Rows
 * that stack like that are no table: each piece is a paragraph of its own, set as a frame at its place on the page.
 */

const FONTS: PdfContentFont[] = [{ name: 'Body', bold: false, italic: false, monospace: false, serif: false }];
const SIZE = 12;

function item(text: string, x: number, baseline: number): PdfContentItem {
  return { text, x, baseline, width: text.length * 6, size: SIZE, font: 0, rtl: false, angled: false, vertical: false };
}

function pageOf(rows: { pieces: [string, number][]; baseline: number }[]): PdfPageContent {
  const items = rows.flatMap((row) => row.pieces.map(([text, x]) => item(text, x, row.baseline)));
  return { pageNumber: 1, width: 612, height: 792, items, rules: [], images: [], unmappedGlyphs: 0, operatorsSkipped: false, rulesTruncated: false };
}

/** Three rows of a fraction: pieces 60 points apart, rows `step` points apart. */
function fractionPage(step: number): PdfPageContent {
  return pageOf([
    { pieces: [['dσ', 100], ['a2cos2', 160], ['b2E2', 280]], baseline: 200 },
    { pieces: [['=', 100], ['=', 160], ['cos2', 280]], baseline: 200 + step },
    { pieces: [['dΩ', 100], ['4E2', 160], ['Q4', 280]], baseline: 200 + 2 * step },
  ]);
}

describe('rows of an equation that stand closer than a line', () => {
  it('are no table: every piece is a paragraph and a frame at its place', () => {
    const { tables, model } = layoutPdf([fractionPage(8)], FONTS, { pages: true });
    expect(tables).toHaveLength(0);
    const paragraphs = model.sections.flatMap((section) => section.blocks).filter((block) => block.type === 'paragraph');
    expect(paragraphs).toHaveLength(9);
    for (const paragraph of paragraphs) expect(paragraph.format?.frame).toBeDefined();
  });

  it('keep every line positioned in the layout of the page', () => {
    const [layout] = layoutPdfPages([fractionPage(8)], FONTS);
    const lines = layout.blocks.flatMap((block) => (block.kind === 'paragraph' ? block.paragraph.lines : []));
    expect(lines).toHaveLength(3);
    expect(lines.every((line) => line.positioned === true && line.segments?.length === 3)).toBe(true);
  });

  it('stay a table when the rows stand a line or more apart', () => {
    const { tables } = layoutPdf([fractionPage(15)], FONTS, { pages: true });
    expect(tables).toHaveLength(1);
  });
});
