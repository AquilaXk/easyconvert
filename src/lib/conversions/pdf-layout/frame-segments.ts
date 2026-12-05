import { paragraphsOfFlow } from './paragraphs';
import { mergeSegments } from './columns';
import type { LayoutLine, Paragraph } from './types';

/**
 * A line the page drew as pieces with a wide gap between them (the labels of a map that stand on one baseline, the pieces of a footer)
 * is one line of text in the model, the pieces joined by a space. Set as a frame at the place of its first piece, the later pieces move
 * left to where the first one ends. A frame holds one piece each instead, at the place the page had it. pdfminer.six splits a line into
 * separate text lines at a gap of more than `char_margin` (2 character widths); a gap of a few em is the same thought for text that
 * is not set as a flow, where a gap of one em or two is a space between words of a sparse line.
 */

/** A gap wider than this many em (of the larger piece) between two pieces of a line makes them separate frames. */
export const FRAME_GAP_EM = 3;

/** Whether `right` stands more than `FRAME_GAP_EM` em to the right of the end of `left`. */
export function standsApart(left: Pick<LayoutLine, 'box' | 'size'>, right: Pick<LayoutLine, 'box' | 'size'>): boolean {
  return right.box.x0 - left.box.x1 > FRAME_GAP_EM * Math.max(left.size, right.size);
}

/** The groups of segments of `line`, a new group after each gap wider than `FRAME_GAP_EM`; one group when no gap is that wide. */
function groupsOf(line: LayoutLine): LayoutLine[][] {
  const pieces = line.segments ?? [];
  const groups: LayoutLine[][] = [];
  pieces.forEach((piece, index) => {
    const before = pieces[index - 1];
    if (before && standsApart(before, piece)) groups.push([piece]);
    else if (before) groups[groups.length - 1].push(piece);
    else groups.push([piece]);
  });
  return groups;
}

/** The paragraphs of the pieces of a one-line paragraph that stand apart, left to right, or undefined when it has no such gap. */
export function paragraphsApart(paragraph: Paragraph): Paragraph[] | undefined {
  if (paragraph.lines.length !== 1) return undefined;
  const [line] = paragraph.lines;
  if (line.rtl || line.vertical || line.turn || line.angled || line.segments === undefined || line.segments.length < 2) return undefined;
  const groups = groupsOf(line);
  if (groups.length < 2) return undefined;
  return groups.flatMap((group) => paragraphsOfFlow([mergeSegments([...group])], paragraph.flow, paragraph.pageNumber, paragraph.full));
}
