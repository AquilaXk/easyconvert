import type { PageBlock } from './index';
import { writtenSize, type WrapMetrics } from './wrap-fit';
import type { Box, LayoutLine, Paragraph, StyledRun } from './types';

/**
 * The runs of a page turned a quarter (a landscape table printed on a portrait page, whose lines read up the page) are one frame each
 * in the writer, and the office suite's time to open a document grows with the square of its frames: every frame it makes walks the
 * list of all the frames the document has made so far (`govdocs1-004487`: 5,592 frames take 52 to 76 s, 1,761 take 7 s). A table's runs
 * stand on the baselines of its rows, so the runs of one baseline are set in one frame, each at the place it stands on the page by the
 * space between it and the run before, which is the width of the run before in the writer's face (the one measured to wrap the lines of
 * the page) subtracted from the distance between their starts.
 */

/** Turned runs a document may have before they are set a baseline to a frame; below it every run is a frame of its own, as the page drew it. */
export const TURNED_FRAME_BUDGET = 1000;
/** Points the baselines of runs of one line may differ by. */
const BASELINE_TOLERANCE = 0.5;
/** Points a run may reach into the one after it, in the writer's face, before they cannot share a frame (the next one is set that much late). */
const OVERLAP_TOLERANCE = 1;
/** Gaps narrower than this many points are no gap: the writer sets the runs one after the other. */
const MIN_GAP_PT = 0.3;

interface Candidate {
  index: number;
  paragraph: Paragraph;
  turn: NonNullable<LayoutLine['turn']>;
  /** Where the run starts along the page's y, and how long the writer sets it. */
  start: number;
  length: number;
  size: number;
}

/** The width in points the writer sets the words of a paragraph in, or undefined for a character its faces lack. */
function writtenLength(paragraph: Paragraph, size: number, metrics: WrapMetrics): number | undefined {
  const words = metrics.wordsOf(paragraph.runs, size);
  if (!words || words.length === 0) return undefined;
  return words.reduce((sum, word, at) => sum + word.width + (at === 0 ? 0 : word.gap), 0);
}

/** The paragraphs of a turned page that are one run, are no heading and stand on a face the writer can measure, with where they start along the page. */
function candidatesOf(blocks: readonly PageBlock[], keep: (paragraph: Paragraph) => boolean, wrap: { metrics: WrapMetrics; bodySize: number }): Candidate[] {
  const found: Candidate[] = [];
  blocks.forEach((block, index) => {
    if (block.kind !== 'paragraph') return;
    const { paragraph } = block;
    const [line] = paragraph.lines;
    if (paragraph.lines.length !== 1 || !line.turn || paragraph.rtl || keep(paragraph) || paragraph.runs.some((run) => run.fill !== undefined || run.columnBreak)) return;
    const size = writtenSize(Math.abs(paragraph.size - wrap.bodySize) > 0.5 ? paragraph.size : wrap.bodySize);
    const length = writtenLength(paragraph, size, wrap.metrics);
    if (length === undefined) return;
    found.push({ index, paragraph, turn: line.turn, start: line.turn === 'up' ? paragraph.box.y1 : paragraph.box.y0, length, size });
  });
  return found;
}

/** The runs of the candidates of one line in reading order, cut where a run would start before the one before it ends in the writer's face. */
function chainsOf(line: Candidate[]): Candidate[][] {
  const up = line[0].turn === 'up';
  const ordered = [...line].sort((a, b) => (up ? b.start - a.start : a.start - b.start));
  const chains: Candidate[][] = [];
  // Where the writer's text of the open chain ends, from the start of its first run.
  let reach = 0;
  for (const candidate of ordered) {
    const chain = chains[chains.length - 1];
    const offset = chain ? Math.abs(candidate.start - chain[0].start) : 0;
    if (chain && offset >= reach - OVERLAP_TOLERANCE) {
      chain.push(candidate);
      reach = Math.max(offset, reach) + candidate.length;
    } else {
      chains.push([candidate]);
      reach = candidate.length;
    }
  }
  return chains;
}

function unionOf(paragraphs: readonly Paragraph[]): Box {
  return {
    x0: Math.min(...paragraphs.map((paragraph) => paragraph.box.x0)),
    x1: Math.max(...paragraphs.map((paragraph) => paragraph.box.x1)),
    y0: Math.min(...paragraphs.map((paragraph) => paragraph.box.y0)),
    y1: Math.max(...paragraphs.map((paragraph) => paragraph.box.y1)),
  };
}

/** One paragraph for a chain of runs of one line: their runs in reading order with the space the page left between them. */
function mergedParagraph(chain: readonly Candidate[]): Paragraph {
  const [head] = chain;
  const runs: StyledRun[] = [];
  let cursor = 0;
  chain.forEach((candidate) => {
    const offset = Math.abs(candidate.start - head.start);
    const gap = offset - cursor;
    if (runs.length > 0 && gap >= MIN_GAP_PT) runs.push({ text: ' ', bold: false, italic: false, monospace: false, gapPt: gap });
    runs.push(...candidate.paragraph.runs);
    cursor = Math.max(offset, cursor) + candidate.length;
  });
  const box = unionOf(chain.map((candidate) => candidate.paragraph));
  const [line] = head.paragraph.lines;
  const text = runs.map((run) => run.text).join('');
  return { ...head.paragraph, runs, text, box, lines: [{ ...line, runs, text, box, pageBox: box }] };
}

/**
 * The page blocks with the paragraphs of runs turned a quarter that share a baseline set as one paragraph each, when the document has
 * more than `TURNED_FRAME_BUDGET` of them. A merged paragraph takes the place of the first run it holds.
 * @param keep paragraphs that stay as they are (headings, which a merged line would lose)
 */
export function mergeTurnedLines(blocks: PageBlock[], keep: (paragraph: Paragraph) => boolean, wrap: { metrics: WrapMetrics; bodySize: number }): PageBlock[] {
  const candidates = candidatesOf(blocks, keep, wrap);
  if (candidates.length <= TURNED_FRAME_BUDGET) return blocks;
  // Runs of one page, one direction and one size whose baselines are within a tolerance of the first one's make a line.
  const sorted = [...candidates].sort((a, b) => a.paragraph.pageNumber - b.paragraph.pageNumber || a.turn.localeCompare(b.turn) || a.size - b.size || a.paragraph.lines[0].baseline - b.paragraph.lines[0].baseline);
  const lines: Candidate[][] = [];
  for (const candidate of sorted) {
    const line = lines[lines.length - 1];
    const [first] = line ?? [];
    const sameLine =
      first !== undefined &&
      first.paragraph.pageNumber === candidate.paragraph.pageNumber &&
      first.turn === candidate.turn &&
      first.size === candidate.size &&
      candidate.paragraph.lines[0].baseline - first.paragraph.lines[0].baseline <= BASELINE_TOLERANCE;
    if (sameLine) line.push(candidate);
    else lines.push([candidate]);
  }
  const replaced = new Map<number, PageBlock>();
  const dropped = new Set<number>();
  for (const line of lines) {
    for (const chain of chainsOf(line)) {
      if (chain.length < 2) continue;
      const first = Math.min(...chain.map((candidate) => candidate.index));
      const entry = blocks[first] as Extract<PageBlock, { kind: 'paragraph' }>;
      replaced.set(first, { ...entry, paragraph: mergedParagraph(chain) });
      for (const candidate of chain) if (candidate.index !== first) dropped.add(candidate.index);
    }
  }
  return blocks.flatMap((block, index) => (dropped.has(index) ? [] : [replaced.get(index) ?? block]));
}
