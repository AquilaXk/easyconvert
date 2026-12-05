import { paragraphOf } from './paragraphs';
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
export const FRAME_GAP_EM = 2.5;

/** Whether `right` stands more than `FRAME_GAP_EM` em to the right of the end of `left`. */
export function standsApart(left: Pick<LayoutLine, 'box' | 'size'>, right: Pick<LayoutLine, 'box' | 'size'>): boolean {
  return right.box.x0 - left.box.x1 > FRAME_GAP_EM * Math.max(left.size, right.size);
}

/** The groups of segments of `line`, a new group after each gap wider than `FRAME_GAP_EM`; undefined when the line is not made of pieces or has no such gap. */
function groupsOf(line: LayoutLine): LayoutLine[][] | undefined {
  const pieces = line.segments;
  if (pieces === undefined || pieces.length < 2 || line.rtl || line.vertical || line.turn || line.angled) return undefined;
  const groups: LayoutLine[][] = [];
  pieces.forEach((piece, index) => {
    if (index > 0 && !standsApart(pieces[index - 1], piece)) groups[groups.length - 1].push(piece);
    else groups.push([piece]);
  });
  return groups.length > 1 ? groups : undefined;
}

/**
 * The paragraphs a paragraph set as frames is made of when a line of it has pieces that stand apart: a paragraph for each piece of such
 * a line, and for the lines between them that have none the paragraph they were, so a line of a wrapped paragraph that holds a tab does
 * not take the lines around it apart. Undefined when no line has such a gap.
 */
export function paragraphsApart(paragraph: Paragraph): Paragraph[] | undefined {
  const { flow, pageNumber, full } = paragraph;
  const apart = paragraph.lines.map(groupsOf);
  if (apart.every((groups) => groups === undefined)) return undefined;
  const parts: Paragraph[] = [];
  let plain: LayoutLine[] = [];
  const flush = (): void => {
    if (plain.length > 0) parts.push(paragraphOf(plain, flow, pageNumber, full));
    plain = [];
  };
  paragraph.lines.forEach((line, index) => {
    const groups = apart[index];
    if (groups === undefined) {
      plain.push(line);
      return;
    }
    flush();
    for (const group of groups) parts.push(paragraphOf([mergeSegments([...group])], flow, pageNumber, full));
  });
  flush();
  return parts;
}
