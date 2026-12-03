import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { convertFile } from '../src/lib/conversions/index';
import { onePagePdf } from './helpers/one-page-pdf';

/**
 * A ruled table of a PDF page written as a table of the slide (src/lib/conversions/office/pdf-pptx.ts, pdf-table-borders.ts): its rows are as high
 * as the page's rules are apart, a border is written only where a rule lies, the rules the table took are not drawn again, and a table whose
 * rows could not hold their text stays text and rules.
 */

const FONT = '/Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >>';
const EMU_PER_POINT = 12_700;

/** Horizontal rules at the given PDF y, vertical rules at the given x, between the table's edges, as stroked lines. */
function grid(xs: number[], ys: number[]): string {
  const horizontal = ys.map((y) => `${xs[0]} ${y} m ${xs[xs.length - 1]} ${y} l S`).join(' ');
  const vertical = xs.map((x) => `${x} ${ys[0]} m ${x} ${ys[ys.length - 1]} l S`).join(' ');
  return `0 0 0 RG 0.5 w ${horizontal} ${vertical}`;
}

const text = (x: number, y: number, size: number, shown: string): string => `BT /F1 ${size} Tf ${x} ${y} Td (${shown}) Tj ET`;

async function slideOf(content: string): Promise<string> {
  const pptx = (await convertFile(onePagePdf(content, { resources: FONT }), 'pdf', 'pptx', {}, 'table.pdf')).buffer;
  return (await JSZip.loadAsync(pptx)).file('ppt/slides/slide1.xml')!.async('string');
}

const cells = [text(55, 137, 10, 'Alpha'), text(155, 137, 10, 'Beta'), text(55, 117, 10, 'Gamma'), text(155, 117, 10, 'Delta'), text(55, 97, 10, 'Eps'), text(155, 97, 10, 'Zeta')].join(' ');

describe('a ruled table written as a table of the slide', () => {
  it('has the rows as high as the rules are apart and draws no rule of its own grid again', async () => {
    const slide = await slideOf(`${grid([50, 150, 250], [150, 130, 110, 90])} ${cells}`);
    expect(slide.match(/<a:tbl>/g)).toHaveLength(1);
    expect([...slide.matchAll(/<a:tr h="(\d+)"/g)].map((match) => Number(match[1]))).toEqual([20, 20, 20].map((pitch) => pitch * EMU_PER_POINT));
    expect([...slide.matchAll(/<a:gridCol w="(\d+)"/g)].map((match) => Number(match[1]))).toEqual([100 * EMU_PER_POINT, 100 * EMU_PER_POINT]);
    expect(slide).not.toContain('<p:cxnSp>');
    // Every edge has a rule, so every cell has its four borders.
    expect(slide.match(/<a:ln[LRTB] w="[1-9]\d*"><a:solidFill>/g)).toHaveLength(6 * 4);
  });

  it('writes the first line of a cell as far from the borders as the page has it', async () => {
    const slide = await slideOf(`${grid([50, 150, 250], [150, 130, 110, 90])} ${cells}`);
    const margins = /<a:tcPr marL="(\d+)" marR="0" marT="(\d+)" marB="0" anchor="t">/.exec(slide)!;
    // "Alpha" starts 5 points right of the left rule; its line box starts a few points below the top rule.
    expect(Number(margins[1])).toBeGreaterThan(4 * EMU_PER_POINT);
    expect(Number(margins[1])).toBeLessThan(6 * EMU_PER_POINT);
    expect(Number(margins[2])).toBeLessThan(10 * EMU_PER_POINT);
  });

  it('draws only the part of a thin bar that lies outside the table when the bar runs on past it', async () => {
    // A filled bar on the second grid line from x = 50 to 350, over a table that reaches x = 250.
    const slide = await slideOf(`${grid([50, 150, 250], [150, 130, 110, 90])} 0 0 0 rg 50 129.7 300 0.6 re f ${cells}`);
    const bars = [...slide.matchAll(/<p:sp>(?:(?!<\/p:sp>).)*?<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>(?:(?!<\/p:sp>).)*?<\/p:sp>/g)]
      .map((match) => match.slice(1).map(Number))
      .filter(([, , , height]) => height <= 1 * EMU_PER_POINT);
    expect(bars).toHaveLength(1);
    expect(bars[0][0]).toBeGreaterThanOrEqual(249 * EMU_PER_POINT);
    expect(bars[0][0] + bars[0][2]).toBeGreaterThanOrEqual(349 * EMU_PER_POINT);
  });

  it('keeps no table, and keeps the rules, when the rows are lower than their text', async () => {
    const tight = [text(55, 143, 12, 'Alpha'), text(155, 143, 12, 'Beta'), text(55, 136, 12, 'Gamma'), text(155, 136, 12, 'Delta'), text(55, 129, 12, 'Eps'), text(155, 129, 12, 'Zeta')].join(' ');
    const slide = await slideOf(`${grid([50, 150, 250], [150, 143, 136, 129])} ${tight}`);
    expect(slide).not.toContain('<a:tbl>');
    // Three horizontal and three vertical rules stay as the page's lines.
    expect(slide.match(/<p:cxnSp>/g)?.length).toBeGreaterThanOrEqual(6);
    expect(slide).toContain('Alpha');
  });
});
