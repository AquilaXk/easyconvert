import { describe, expect, it } from 'vitest';
import { layoutPdf } from '../src/lib/conversions/pdf-layout';
import type { Block } from '../src/lib/conversions/document-model/model';
import type { PdfContentFont, PdfContentItem, PdfPageContent } from '../src/lib/conversions/pdf-text-types';

/**
 * The pieces of one baseline that stand far apart (the labels of a map, the pieces of a footer) were one line of one frame, joined
 * by a space, so every piece after the first stood where the one before it ended, left of its place on the page
 * (`govdocs1-000152` pages 59 to 66). A gap of more than 3 em makes a frame of each piece at the place the page had it.
 */

const FONTS: PdfContentFont[] = [{ name: 'Body', bold: false, italic: false, monospace: false, serif: false }];
const SIZE = 12;

function item(text: string, x: number, baseline: number): PdfContentItem {
  return { text, x, baseline, width: text.length * 6, size: SIZE, font: 0, rtl: false, angled: false, vertical: false };
}

function page(pageNumber: number, items: PdfContentItem[]): PdfPageContent {
  return { pageNumber, width: 600, height: 800, items, rules: [], images: [], unmappedGlyphs: 0, operatorsSkipped: false, rulesTruncated: false };
}

/** A page with a line of body text and the pieces of its foot, each `[text, x]` on one baseline. */
function withFoot(pageNumber: number, foot: [string, number][]): PdfPageContent {
  return page(pageNumber, [item(`Body of page ${pageNumber} that is long enough to be a line`, 72, 200), ...foot.map(([text, x]) => item(text, x, 760))]);
}

const framesOf = (blocks: Block[]): { text: string; x: number }[] =>
  blocks.flatMap((block) => (block.type === 'paragraph' && block.format?.frame ? [{ text: block.runs.map((run) => run.text).join(''), x: block.format.frame.xPt }] : []));

describe('a footer line that a page keeps as frames', () => {
  const part: [string, number][] = [['Annual Report 2006', 72]];

  it('is a frame for each piece that stands more than 3 em from the one before it, at the place the page had it', () => {
    const { model } = layoutPdf([withFoot(1, part), withFoot(2, part), withFoot(3, [['Draft note', 72], ['Page 3 of 9', 400]]), withFoot(4, [['Draft note', 72], ['Page 4 of 9', 400]])], FONTS, { pages: true });
    expect(framesOf(model.sections[2].blocks)).toEqual([
      { text: 'Draft note', x: 72 },
      { text: 'Page 3 of 9', x: 400 },
    ]);
  });

  it('keeps pieces that stand 2 em apart as one frame', () => {
    const { model } = layoutPdf([withFoot(1, part), withFoot(2, part), withFoot(3, [['Draft note', 72], ['Page 3 of 9', 72 + 60 + 24]]), withFoot(4, [['Draft note', 72], ['Page 4 of 9', 72 + 60 + 24]])], FONTS, { pages: true });
    expect(framesOf(model.sections[2].blocks)).toEqual([{ text: 'Draft note Page 3 of 9', x: 72 }]);
  });
});

describe('a running footer whose pieces stand far apart', () => {
  const footer = (pageNumber: number): PdfPageContent => withFoot(pageNumber, [['Annual Report', 72], ['June 2006', 400], ['Vol. 9', 470]]);

  it('keeps the gap between the pieces as a gap run, and the space between near ones as a space', () => {
    const { model } = layoutPdf([1, 2, 3].map(footer), FONTS, { pages: true });
    const runs = (model.pageFooter ?? [])[0] ?? [];
    expect(runs.map((run) => run.text)).toEqual(['Annual Report', ' ', 'June 2006 Vol. 9']);
    expect(runs.map((run) => run.gapPt)).toEqual([undefined, 400 - (72 + 13 * 6), undefined]);
  });
});
