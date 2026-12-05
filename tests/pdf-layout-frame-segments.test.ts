import { describe, expect, it } from 'vitest';
import { layoutPdf } from '../src/lib/conversions/pdf-layout';
import type { Block } from '../src/lib/conversions/document-model/model';
import { mergeSegments } from '../src/lib/conversions/pdf-layout/columns';
import { extraFramesOf, joinedWithGaps, paragraphsApart } from '../src/lib/conversions/pdf-layout/frame-segments';
import { paragraphOf } from '../src/lib/conversions/pdf-layout/paragraphs';
import type { LayoutLine } from '../src/lib/conversions/pdf-layout/types';
import type { PdfContentFont, PdfContentItem, PdfPageContent } from '../src/lib/conversions/pdf-text-types';

/**
 * The pieces of one baseline that stand far apart (the labels of a map, the pieces of a footer) were one line of one frame, joined
 * by a space, so every piece after the first stood where the one before it ended, left of its place on the page
 * (`govdocs1-000152` pages 59 to 66). A gap of more than 2.5 em makes a frame of each piece at the place the page had it.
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

  it('is a frame for each piece that stands more than 2.5 em from the one before it, at the place the page had it', () => {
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

describe('a paragraph of two lines whose pieces stand apart', () => {
  /** A piece of a line of 12 point type: `text` from `x` as wide as it is long at 6 points a character. */
  function piece(text: string, x: number, baseline: number): LayoutLine {
    const box = { x0: x, x1: x + text.length * 6, y0: baseline - 10, y1: baseline + 3 };
    return { runs: [{ text, bold: false, italic: false, monospace: false }], text, box, baseline, size: SIZE, bold: false, italic: false, monospace: false, rtl: false, fontKey: 'Body', vertical: false };
  }
  const row = (baseline: number, pieces: [string, number][]): LayoutLine => mergeSegments(pieces.map(([text, x]) => piece(text, x, baseline)));

  it('is a paragraph for each piece of each line, and keeps the lines that have none as one paragraph', () => {
    const lines = [
      row(100, [['KMSC-04-07', 300], ['KMSC-02-39', 400]]),
      row(112, [['22.2 ft', 300], ['27.8 ft', 400]]),
      row(124, [['one label on its own', 300]]),
      row(136, [['and the line it goes on in', 300]]),
    ];
    const parts = paragraphsApart(paragraphOf(lines, 1, 1, false));
    expect(parts?.map((part) => [part.text, part.box.x0])).toEqual([
      ['KMSC-04-07', 300],
      ['KMSC-02-39', 400],
      ['22.2 ft', 300],
      ['27.8 ft', 400],
      ['one label on its own and the line it goes on in', 300],
    ]);
  });

  it('counts the frames more that its pieces make, and joins the pieces of one line with a gap run when the document has too many', () => {
    const lines = [row(100, [['KMSC-04-07', 300], ['KMSC-02-39', 400], ['KMSC-02-40', 500]]), row(112, [['22.2 ft', 300], ['27.8 ft', 400]])];
    const paragraph = paragraphOf(lines, 1, 1, false);
    expect(extraFramesOf(paragraph)).toBe(3);
    const joined = joinedWithGaps(paragraphsApart(paragraph) ?? []);
    expect(joined.map((part) => [part.text, part.box.x0, part.box.x1])).toEqual([
      ['KMSC-04-07 KMSC-02-39 KMSC-02-40', 300, 560],
      ['22.2 ft 27.8 ft', 300, 442],
    ]);
    expect(joined[0].runs.filter((run) => run.gapPt !== undefined).map((run) => Math.round(run.gapPt ?? 0))).toEqual([40, 40]);
  });

  it('is none when no line has pieces that stand apart', () => {
    expect(paragraphsApart(paragraphOf([row(100, [['KMSC-04-07', 300], ['22.2 ft', 300 + 60 + 24]])], 1, 1, false))).toBeUndefined();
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

describe('a one-word heading that is wider at its style size than its column', () => {
  const heads: PdfContentFont[] = [
    { name: 'BigH', bold: true, italic: false, serif: false, monospace: false },
    { name: 'Body', bold: false, italic: false, serif: false, monospace: false },
    { name: 'BoldBody', bold: true, italic: false, serif: false, monospace: false },
  ];
  const run = (text: string, x: number, baseline: number, width: number, size: number, font: number): PdfContentItem => ({ text, x, baseline, width, size, font, rtl: false, angled: false, vertical: false });

  it('keeps its own size, since the writer breaks a word that does not fit its line (a web address under a style of 12 points)', () => {
    const lines = ['operations or cycling representing the idealization of', 'the processes in certain heat engines in which the', 'working fluid is a liquid and its vapor over cycles.'];
    const { model } = layoutPdf(
      [
        page(1, [
          // Four larger heading tiers (24, 19, 15, 12), so the style of the level of the bold 10 point line is 12 points.
          run('Part One', 48, 30, 100, 24, 0),
          run('Chapter One', 48, 52, 110, 19, 0),
          run('Section One', 48, 70, 100, 15, 0),
          run('Subsection One', 48, 86, 100, 12, 0),
          run('http://www.terraquest.com/va/history/index.html', 48, 110, 235, 10, 2),
          ...lines.map((text, index) => run(text, 48, 122 + index * 12, 245, 10, 1)),
          ...['Second column text filling the right side cleanly.', 'More text in the second column matching line count.', 'Third line of the second column keeps gutter clear.', 'Fourth line of the second column finishes column.'].map((text, index) => run(text, 318, 110 + index * 12, 245, 10, 1)),
        ]),
      ],
      heads,
      { pages: true }
    );
    const address = model.sections.flatMap((section) => section.blocks).find((block) => block.type === 'heading' && block.runs.some((piece) => piece.text.includes('http://')));
    expect(address?.type === 'heading' ? address.size : undefined).toBe(10);
  });
});

describe('a document with more pieces that stand apart than its frames can bear', () => {
  /** `count` pages that keep a footer of their own with three pieces, after one more page than that with the footer of the part. */
  const pagesOf = (count: number): PdfPageContent[] => [
    ...Array.from({ length: count + 1 }, (_, index) => withFoot(index + 1, [['Annual Report 2006', 72]])),
    ...Array.from({ length: count }, (_, index) => withFoot(count + index + 2, [['Draft note', 72], [`Page ${count + index + 2} of 999`, 250], ['Sheet', 450]])),
  ];

  it('sets the pieces of a line in one frame with gap runs between them, and under the budget a frame for each', () => {
    const few = layoutPdf(pagesOf(4), FONTS, { pages: true }).model.sections[5].blocks;
    expect(framesOf(few).map((frame) => frame.text)).toEqual(['Draft note', 'Page 6 of 999', 'Sheet']);
    const many = layoutPdf(pagesOf(260), FONTS, { pages: true }).model.sections[262].blocks;
    expect(framesOf(many).map((frame) => frame.text)).toEqual(['Draft note Page 263 of 999 Sheet']);
    const block = many.find((entry) => entry.type === 'paragraph' && entry.format?.frame);
    expect(block?.type === 'paragraph' ? block.runs.filter((run) => run.gapPt !== undefined).length : 0).toBe(2);
  }, 30_000);
});
