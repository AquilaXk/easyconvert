import { describe, expect, it } from 'vitest';
import { layoutPdf, type PageBlock } from '../src/lib/conversions/pdf-layout';
import { mergeTurnedLines, TURNED_FRAME_BUDGET } from '../src/lib/conversions/pdf-layout/turned-lines';
import { WrapMetrics } from '../src/lib/conversions/pdf-layout/wrap-fit';
import type { Box, LayoutLine, Paragraph } from '../src/lib/conversions/pdf-layout/types';
import type { PdfPageContent } from '../src/lib/conversions/pdf-text-types';

/**
 * Runs turned a quarter (a landscape table on a portrait page) are one frame each in the writer, and the office suite opens a document
 * in a time that grows with the square of its frames, so a document with more than `TURNED_FRAME_BUDGET` of them sets the runs of one
 * baseline in one frame. The runs here read up the page: a run starts at the bottom (`box.y1`) and its glyphs stand on `x`.
 */

const METRICS = new WrapMetrics('serif');
const WRAP = { metrics: METRICS, bodySize: 10 };
const SIZE = 10;
/** The width of "ab" in Times at 10 points: a is 444 and b 500 thousandths of an em. */
const AB = 9.44;

function turnedRun(text: string, x: number, start: number, length: number, extra: Partial<Paragraph> = {}, turn: 'up' | 'down' = 'up'): PageBlock {
  const box: Box = turn === 'up' ? { x0: x - 7, x1: x + 2, y0: start - length, y1: start } : { x0: x - 2, x1: x + 7, y0: start, y1: start + length };
  const run = { text, bold: false, italic: false, monospace: false };
  const line: LayoutLine = { runs: [run], text, box, pageBox: box, baseline: x, size: SIZE, bold: false, italic: false, monospace: false, rtl: false, fontKey: 'f', vertical: false, turn };
  const paragraph: Paragraph = { runs: [run], text, lines: [line], box, size: SIZE, bold: false, italic: false, monospace: false, rtl: false, fontKey: 'f', firstLineX: box.x0, leftX: box.x0, flow: 1, pageNumber: 1, full: true, ...extra };
  return { kind: 'paragraph', paragraph, full: true, columns: 1, band: -1 };
}

/** Runs enough of other baselines to put the document above the budget. */
function filler(count: number): PageBlock[] {
  return Array.from({ length: count }, (_, index) => turnedRun('ab', 100 + index * 20, 700, AB));
}

const paragraphs = (blocks: PageBlock[]): Paragraph[] => blocks.flatMap((block) => (block.kind === 'paragraph' ? [block.paragraph] : []));
const keepNone = (): boolean => false;

describe('the runs of a turned line', () => {
  it('stay a frame each in a document within the budget', () => {
    const blocks = [turnedRun('ab', 50, 700, AB), turnedRun('ab', 50, 600, AB), ...filler(TURNED_FRAME_BUDGET - 3)];
    expect(blocks).toHaveLength(TURNED_FRAME_BUDGET - 1);
    expect(mergeTurnedLines(blocks, keepNone, WRAP)).toBe(blocks);
  });

  it('share one paragraph above the budget, in reading order, with the space the page left between them in the writer\'s face', () => {
    // Read up: the run that starts lowest on the page comes first. The second starts 100 points above the first, so the space
    // between them is those 100 points less the width the writer sets the first in; the third follows the second at the same distance.
    const blocks = [turnedRun('ab', 50, 500, AB), turnedRun('ab', 50, 700, AB), turnedRun('ab', 50, 600, AB), ...filler(TURNED_FRAME_BUDGET)];
    const merged = paragraphs(mergeTurnedLines(blocks, keepNone, WRAP));
    expect(merged).toHaveLength(TURNED_FRAME_BUDGET + 1);
    const [line] = merged;
    expect(line.text).toBe('ab ab ab');
    expect(line.runs.map((run) => run.gapPt?.toFixed(1))).toEqual([undefined, '90.6', undefined, '90.6', undefined]);
    expect(line.box).toEqual({ x0: 43, x1: 52, y0: 500 - AB, y1: 700 });
    expect(line.lines).toHaveLength(1);
    expect(line.lines[0].box).toEqual(line.box);
    expect(line.lines[0].turn).toBe('up');
  });

  it('read down start at the top, and keep a gap only where the page left one', () => {
    const blocks = [
      turnedRun('ab', 50, 100, AB, {}, 'down'),
      turnedRun('ab', 50.3, 100 + AB, AB, {}, 'down'),
      turnedRun('ab', 50, 300, AB, {}, 'down'),
      ...filler(TURNED_FRAME_BUDGET),
    ];
    const [line] = paragraphs(mergeTurnedLines(blocks, keepNone, WRAP));
    expect(line.text).toBe('abab ab');
    expect(line.runs.filter((run) => run.gapPt !== undefined)).toHaveLength(1);
    expect(line.box.y0).toBe(100);
    expect(line.box.y1).toBe(300 + AB);
  });

  it('are cut where one would start before the one before it ends', () => {
    // The second starts 5 points after the first, which the writer sets 9.44 wide: it cannot share the frame.
    const blocks = [turnedRun('ab', 50, 700, AB), turnedRun('ab', 50, 695, AB), turnedRun('ab', 50, 600, AB), ...filler(TURNED_FRAME_BUDGET)];
    const merged = paragraphs(mergeTurnedLines(blocks, keepNone, WRAP));
    expect(merged.filter((paragraph) => paragraph.lines.length === 1 && paragraph.text.includes(' '))).toHaveLength(1);
    expect(merged.map((paragraph) => paragraph.text).filter((text) => text !== 'ab').sort()).toEqual(['ab ab']);
    expect(merged).toHaveLength(TURNED_FRAME_BUDGET + 3 - 1);
  });

  it('on other baselines, of other sizes or of other pages stay apart', () => {
    const odd = turnedRun('ab', 50, 600, AB, { size: 14 });
    const otherPage = turnedRun('ab', 50, 500, AB, { pageNumber: 2 });
    const blocks = [turnedRun('ab', 50, 700, AB), turnedRun('ab', 51.5, 650, AB), odd, otherPage, ...filler(TURNED_FRAME_BUDGET)];
    expect(paragraphs(mergeTurnedLines(blocks, keepNone, WRAP))).toHaveLength(TURNED_FRAME_BUDGET + 4);
  });

  it('keep the paragraphs the caller keeps, and do not merge right-to-left text, fills or text the faces cannot measure', () => {
    const heading = turnedRun('ab', 50, 700, AB);
    const rtl = turnedRun('ab', 50, 600, AB, { rtl: true });
    const filled = turnedRun('ab', 50, 500, AB, { runs: [{ text: 'ab', bold: false, italic: false, monospace: false, fill: 'FF0000' }] });
    const unknown = turnedRun('中', 50, 400, AB);
    const plain = turnedRun('ab', 50, 300, AB);
    const kept = new Set([(heading as { paragraph: Paragraph }).paragraph]);
    const blocks = [heading, rtl, filled, unknown, plain, ...filler(TURNED_FRAME_BUDGET)];
    const merged = mergeTurnedLines(blocks, (paragraph) => kept.has(paragraph), WRAP);
    expect(merged).toHaveLength(blocks.length);
  });
});

describe('a page of turned runs read as a document that keeps its pages', () => {
  const font = [{ name: 'f', bold: false, italic: false, serif: true, monospace: false }];
  const cell = (text: string, x: number, start: number): PdfPageContent['items'][number] => ({ text, x, baseline: start, width: 12, size: 7, font: 0, rtl: false, angled: true, vertical: false, turn: 'up' });
  /** A table of `rows` lines turned a quarter with `columns` cells each: a landscape page printed on a portrait one. */
  const page = (rows: number, columns: number): PdfPageContent => ({
    pageNumber: 1,
    width: 612,
    height: 792,
    items: Array.from({ length: rows * columns }, (_, at) => cell(`c${at % 10}`, 40 + Math.floor(at / columns) * 9, 760 - (at % columns) * 30)),
    rules: [],
    shapes: [],
    images: [],
    unmappedGlyphs: 0,
    operatorsSkipped: false,
    rulesTruncated: false,
  });
  const frames = (rows: number, columns: number) => {
    const { model } = layoutPdf([page(rows, columns)], font, { pages: true });
    return model.sections.flatMap((section) => section.blocks).flatMap((block) => (block.type === 'paragraph' && block.format?.frame?.direction === 'btLr' ? [block] : []));
  };

  it('sets one frame to a baseline above the budget and keeps each run in a frame below it', () => {
    expect(frames(20, 20)).toHaveLength(400);
    const merged = frames(60, 20);
    expect(merged).toHaveLength(60);
    // Twenty cells of two characters with the space between them: nineteen gaps, each 30 points from start to start less the width the writer sets a cell in.
    const [line] = merged;
    expect(line.runs.filter((run) => run.gapPt !== undefined)).toHaveLength(19);
    expect(line.runs.filter((run) => run.gapPt === undefined).map((run) => run.text)).toHaveLength(20);
    const length = line.format?.frame?.heightPt ?? 0;
    // The frame is as long as the line runs up the page, with room for a wider face.
    expect(length).toBeGreaterThan(19 * 30 + 12);
  });
});
