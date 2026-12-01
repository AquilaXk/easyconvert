import { describe, expect, it } from 'vitest';
import { InflateBudget } from '../src/lib/conversions/bounded-inflate';
import { advpMathSymbolTexts, isAdvpMathSymbolFont } from '../src/lib/conversions/pdf-glyph-number-fonts';
import { linePitch } from '../src/lib/conversions/pdf-layout/paragraphs';
import type { LayoutLine } from '../src/lib/conversions/pdf-layout/types';
import { mapOpenSymbolAccent, mapOpenSymbolCharacter } from '../src/lib/conversions/pdf-opensymbol-map';
import { FontTable, readPageContent, type ContentPage } from '../src/lib/conversions/pdf-text-content';
import { symbolOrderTexts } from '../src/lib/conversions/pdf-text-symbol-order';
import { PDF_TEXT_MAX_CHARS_PER_PAGE, PdfTextGeometryError } from '../src/lib/conversions/pdf-text-types';
import { type3GlyphTexts } from '../src/lib/conversions/pdf-type3-tounicode';
import { readAdvanceWidths } from '../src/lib/conversions/truetype-cmap';
import { requireRealworldSample } from './helpers/realworld-sample';
import { assertPdfStreamsWithinLimits } from '../src/lib/conversions/pdf-stream-guard';

/**
 * Builds a minimal valid cmap-less, post-less SFNT (`head`, `hhea`, `maxp`, `hmtx`) whose advance widths
 * in 1/1000 em equal `widths`. Used to verify width-matching and fail-closed rejection in `symbolOrderTexts`.
 */
function syntheticSfnt(widths: readonly number[], unitsPerEm = 1000): Buffer {
  const head = Buffer.alloc(54);
  head.writeUInt32BE(0x00010000, 0);
  head.writeUInt16BE(unitsPerEm, 18);
  const hhea = Buffer.alloc(36);
  hhea.writeUInt32BE(0x00010000, 0);
  hhea.writeUInt16BE(widths.length, 34);
  const maxp = Buffer.alloc(6);
  maxp.writeUInt32BE(0x00005000, 0);
  maxp.writeUInt16BE(widths.length, 4);
  const hmtx = Buffer.alloc(widths.length * 4);
  for (let gid = 0; gid < widths.length; gid++) {
    hmtx.writeUInt16BE(Math.round((widths[gid] * unitsPerEm) / 1000), gid * 4);
  }
  const tables: ReadonlyArray<readonly [string, Buffer]> = [
    ['head', head],
    ['hhea', hhea],
    ['hmtx', hmtx],
    ['maxp', maxp],
  ];
  const headerLen = 12 + tables.length * 16;
  const paddedLen = (n: number): number => (n + 3) & ~3;
  const totalLen = headerLen + tables.reduce((sum, [, buf]) => sum + paddedLen(buf.length), 0);
  const out = Buffer.alloc(totalLen);
  out.writeUInt32BE(0x00010000, 0);
  out.writeUInt16BE(tables.length, 4);
  let offset = headerLen;
  tables.forEach(([tag, buf], index) => {
    const rec = 12 + index * 16;
    out.write(tag, rec, 'ascii');
    out.writeUInt32BE(offset, rec + 8);
    out.writeUInt32BE(buf.length, rec + 12);
    buf.copy(out, offset);
    offset += paddedLen(buf.length);
  });
  return out;
}

const emptyWidths = (): Map<number, number> => new Map();

function fakePage(
  fontsById: Record<string, { name: string; type?: string }>,
  opsList: { fnArray: number[]; argsArray: unknown[][] } = { fnArray: [], argsArray: [] }
): ContentPage {
  return {
    getViewport: () => ({
      width: 612,
      height: 792,
      convertToViewportPoint: (x: number, y: number): [number, number] => [x, 792 - y],
    }),
    getOperatorList: async () => opsList,
    commonObjs: {
      has: (id: string) => id in fontsById,
      get: (id: string) => fontsById[id] ?? null,
    },
    objs: {
      has: () => false,
      get: () => null,
    },
  };
}

function layoutLine(text: string, baseline: number, x0: number, x1: number, size = 10): LayoutLine {
  const box = { x0, y0: baseline - size, x1, y1: baseline };
  return {
    text,
    runs: [{ text, bold: false, italic: false, monospace: false }],
    box,
    pageBox: box,
    baseline,
    size,
    bold: false,
    italic: false,
    monospace: false,
    rtl: false,
    vertical: false,
    fontKey: 'Times',
  };
}

describe('symbolOrderTexts (width-verified cmap-less composite symbol and cmex10 fonts)', () => {
  it('recovers Wingdings and Wingdings 2 glyph order from real embedded hmtx tables and fails closed on perturbed widths', async (ctx) => {
    const { bytes } = await requireRealworldSample(ctx, 'gd-070040.pdf');
    const doc = assertPdfStreamsWithinLimits(bytes);
    const wingdings = doc.compositeFonts(200, new InflateBudget(64 * 1024 * 1024)).find((font) => /Wingdings$/i.test(font.descendantName ?? ''));
    expect(wingdings).toBeDefined();
    const program = wingdings!.trueTypeProgram()!;
    const mapped = new Map(symbolOrderTexts(wingdings!.descendantName, program, wingdings!.cidWidths, true));
    expect(mapped.get(0x83)).toBe(0x25aa); // ▪ small square bullet
    expect(mapped.get(0x87)).toBe(0x1f790); // 🞐 bold white square checkbox
    expect(mapped.get(0x89)).toBe(0x2751); // ❏ shadowed white square
    expect(mapped.get(0xce)).toBe(0x1f87a); // ➔ rightwards heavy barb arrow

    // Perturb a single advance width beyond WIDTH_TOLERANCE = 1 -> fail closed.
    const advances = [...readAdvanceWidths(program)!].map((w) => Math.round(w * 1000));
    advances[10] += 5;
    expect(symbolOrderTexts('ABCDEF+Wingdings', syntheticSfnt(advances), emptyWidths, true)).toEqual([]);

    // Mismatched /W width -> fail closed even when hmtx matches.
    const badW = () => new Map([[0x83, 999]]);
    expect(symbolOrderTexts('ABCDEF+Wingdings', program, badW, true)).toEqual([]);
  });

  it('recovers BaKoMa cmex10 big operators and delimiters while omitting standalone wide hats', async (ctx) => {
    const { bytes } = await requireRealworldSample(ctx, 'govdocs1-002384.pdf');
    const doc = assertPdfStreamsWithinLimits(bytes);
    const cmex = doc.compositeFonts(200, new InflateBudget(64 * 1024 * 1024)).find((font) => /cmex10$/i.test(font.descendantName ?? ''));
    expect(cmex).toBeDefined();
    const program = cmex!.trueTypeProgram()!;
    const mapped = new Map(symbolOrderTexts(cmex!.descendantName, program, cmex!.cidWidths, true));
    expect(mapped.get(0x03)).toBe(0x220f); // ∏ producttext
    expect(mapped.get(0x33)).toBe(0x2211); // ∑ summationdisplay
    expect(mapped.get(0x38)).toBe(0x222b); // ∫ integraldisplay
    expect(mapped.get(0x43)).toBe(0x239b); // ⎛ parenlefttp
    expect(mapped.get(0x4f)).toBe(0x23a0); // ⎠ parenrightbt
    expect(mapped.get(0x80)).toBe(0x23aa); // ⎪ braceex
    expect(mapped.has(15)).toBe(false); // hatwide combining accent omitted
    expect(mapped.has(20)).toBe(false); // hatwidest omitted
    expect(mapped.has(47)).toBe(false); // hatwider omitted

    // Truncated glyph count -> fail closed.
    const shortWidths = [...readAdvanceWidths(program)!].slice(0, 100).map((w) => Math.round(w * 1000));
    expect(symbolOrderTexts('KOEIOI+cmex10', syntheticSfnt(shortWidths), emptyWidths, true)).toEqual([]);
  });

  it('refuses unknown, overlong, or corrupt font inputs fail-closed', () => {
    expect(symbolOrderTexts(null, Buffer.alloc(16), emptyWidths, true)).toEqual([]);
    expect(symbolOrderTexts('A'.repeat(128), Buffer.alloc(16), emptyWidths, true)).toEqual([]);
    expect(symbolOrderTexts('Arial', Buffer.alloc(16), emptyWidths, true)).toEqual([]);
    expect(symbolOrderTexts('KOEIEL+cmmi10', Buffer.alloc(16), emptyWidths, true)).toEqual([]);
    expect(symbolOrderTexts('ABCDEF+Wingdings', Buffer.from('not-an-sfnt'), emptyWidths, true)).toEqual([]);
  });
});

describe('advpMathSymbolTexts (AdvP4C4E74 C0/C1 width-verified mapping)', () => {
  it('maps C0 to minus and C1 to middle dot when AdvP4C4E74 widths match, skipping covered codes', () => {
    expect(isAdvpMathSymbolFont('FGDFEG+AdvP4C4E74')).toBe(true);
    expect(isAdvpMathSymbolFont('FGDFJJ+AdvP4C4E51')).toBe(false);
    const font = {
      baseFont: 'FGDFEG+AdvP4C4E74',
      differences: [1, 'C0', 'C1', 104, 'h', 'i'],
      firstChar: 1,
      widths: [770, 270],
    };
    expect(advpMathSymbolTexts(font)).toEqual([
      [1, 0x2212],
      [2, 0x00b7],
    ]);
    expect(advpMathSymbolTexts(font, (code) => code === 1)).toEqual([[2, 0x00b7]]);
  });

  it('fails closed on mismatched widths, wrong font name, or oversized /Differences', () => {
    expect(
      advpMathSymbolTexts({ baseFont: 'FGDFEG+AdvP4C4E74', differences: [1, 'C0', 'C1'], firstChar: 1, widths: [500, 270] })
    ).toEqual([]);
    expect(
      advpMathSymbolTexts({ baseFont: 'FGDFEG+AdvP4C4E74', differences: [1, 'C0'], firstChar: 1, widths: [Number.NaN] })
    ).toEqual([]);
    expect(
      advpMathSymbolTexts({ baseFont: 'FGDFJJ+AdvP4C4E51', differences: [1, 'C0'], firstChar: 1, widths: [770] })
    ).toEqual([]);
    const hostileDiffs = Array.from({ length: 4097 }, () => 'C0');
    expect(
      advpMathSymbolTexts({ baseFont: 'FGDFEG+AdvP4C4E74', differences: hostileDiffs, firstChar: 0, widths: [770] })
    ).toEqual([]);
  });
});

describe('type3GlyphTexts typographic punctuation names', () => {
  it('maps leaderdot, thindash, thrqtrEMdash, and emlowln even with fewer than 4 character names', () => {
    expect(
      type3GlyphTexts(
        { subtype: 'Type3', differences: [0, 'thindash', 'thrqtrEMdash', 3, 'leaderdot'], widths: [32, 100, 0, 50] },
        (code) => code === 2
      )
    ).toEqual([
      [0, '-'],
      [1, '\u2014'],
      [3, '.'],
    ]);
    expect(type3GlyphTexts({ subtype: 'Type3', differences: [0, 'emlowln'], widths: [100] })).toEqual([[0, '_']]);
  });

  it('rejects typographic names in non-Type3 fonts and keeps single-character figure glyphs unmapped below threshold', () => {
    expect(type3GlyphTexts({ subtype: 'Type1', differences: [0, 'leaderdot'], widths: [50] })).toEqual([]);
    expect(type3GlyphTexts({ subtype: 'Type3', differences: [0, ','], widths: [50] })).toEqual([]);
  });
});

describe('OpenSymbol positioned math accents and StarBats bullets', () => {
  it('maps verified StarBats bullets and exposes combining accents separately from standalone character lookup', () => {
    expect(mapOpenSymbolCharacter('EAAAAA+OpenSymbol', 0xe00a)).toBe('▪');
    expect(mapOpenSymbolCharacter('EAAAAA+OpenSymbol', 0xe00c)).toBe('◆');
    expect(mapOpenSymbolAccent('DAAAAA+OpenSymbol', 0xe091)).toBe('\u0302');
    expect(mapOpenSymbolAccent('OpenSymbol', 0xe092)).toBe('\u030c');
    expect(mapOpenSymbolAccent('OpenSymbol', 0xe093)).toBe('\u0306');
    expect(mapOpenSymbolAccent('OpenSymbol', 0xe094)).toBe('\u0301');
    expect(mapOpenSymbolAccent('OpenSymbol', 0xe095)).toBe('\u0300');
    expect(mapOpenSymbolAccent('OpenSymbol', 0xe096)).toBe('\u0303');
    expect(mapOpenSymbolAccent('OpenSymbol', 0xe097)).toBe('\u0304');
    expect(mapOpenSymbolAccent('OpenSymbol', 0xe098)).toBe('\u20d7');
    expect(mapOpenSymbolAccent('OpenSymbol', 0xe09b)).toBe('\u20db');
    expect(mapOpenSymbolAccent('Arial', 0xe091)).toBeUndefined();
  });

  it('attaches positioned OpenSymbol over-accents to overlapping base letters and preserves item colors', async () => {
    const ops = { showText: 1, setFillRGBColor: 2 };
    const page = fakePage(
      { fOpen: { name: 'DAAAAA+OpenSymbol', type: 'TrueType' }, fText: { name: 'GAAAAA+TimesNewRomanPS-ItalicMT', type: 'TrueType' } },
      {
        fnArray: [ops.setFillRGBColor, ops.showText, ops.showText],
        argsArray: [['#800080'], [[{ unicode: 's' }, { unicode: ' ' }]], [[{ unicode: 'σ' }]]],
      }
    );
    const content = {
      items: [
        { str: '\uE091', dir: 'ltr', transform: [24, 0, 0, 24, 182, 497.5], width: 7.9, height: 24, fontName: 'fOpen' },
        { str: 's ', dir: 'ltr', transform: [24, 0, 0, 24, 182.1, 497.5], width: 17.2, height: 24, fontName: 'fText' },
        { str: '\uE091', dir: 'ltr', transform: [24, 0, 0, 24, 283.5, 426.9], width: 7.9, height: 24, fontName: 'fOpen' },
        { str: '\uE0C8', dir: 'ltr', transform: [24, 0, 0, 24, 279, 426.2], width: 15.6, height: 24, fontName: 'fOpen' },
      ],
      styles: {},
    };
    const result = await readPageContent(ops, page, content, 1, new FontTable(), { readOperators: true, imageExtractor: null, unmappedMark: '', colour: true });
    expect(result.unmappedGlyphs).toBe(0);
    expect(result.items.map((item) => item.text)).toEqual(['s\u0302 ', 'σ\u0302']);
    expect(result.items[0].colors).toEqual([{ end: 3, color: 0x800080 }]);
  });

  it('fails closed for non-overlapping accents, non-letter bases, hostile accent stacking, and page character cap', async () => {
    const page = fakePage({ fOpen: { name: 'OpenSymbol', type: 'TrueType' }, fText: { name: 'Times', type: 'TrueType' } });
    // Far-away accent + accent over digits stay unmapped.
    const unattached = await readPageContent(
      {},
      page,
      {
        items: [
          { str: '\uE091', dir: 'ltr', transform: [20, 0, 0, 20, 100, 500], width: 8, height: 20, fontName: 'fOpen' },
          { str: 's', dir: 'ltr', transform: [20, 0, 0, 20, 250, 500], width: 10, height: 20, fontName: 'fText' },
          { str: '\uE091', dir: 'ltr', transform: [20, 0, 0, 20, 300, 500], width: 8, height: 20, fontName: 'fOpen' },
          { str: '7', dir: 'ltr', transform: [20, 0, 0, 20, 300, 500], width: 10, height: 20, fontName: 'fText' },
        ],
        styles: {},
      },
      1,
      new FontTable(),
      { readOperators: false, imageExtractor: null, unmappedMark: '' }
    );
    expect(unattached.unmappedGlyphs).toBe(2);
    expect(unattached.items.map((item) => item.text)).toEqual(['s', '7']);

    // Hostile stacking of 10 identical accents over a single letter caps at 4 attached and counts 6 unmapped.
    const stackedItems = [
      ...Array.from({ length: 10 }, () => ({ str: '\uE091', dir: 'ltr', transform: [20, 0, 0, 20, 100, 500], width: 8, height: 20, fontName: 'fOpen' })),
      { str: 'x', dir: 'ltr', transform: [20, 0, 0, 20, 100, 500], width: 10, height: 20, fontName: 'fText' },
    ];
    const stacked = await readPageContent({}, page, { items: stackedItems, styles: {} }, 1, new FontTable(), {
      readOperators: false,
      imageExtractor: null,
      unmappedMark: '',
    });
    expect(stacked.items[0].text).toBe(`x${'\u0302'.repeat(4)}`);
    expect(stacked.unmappedGlyphs).toBe(6);

    // Exceeding PDF_TEXT_MAX_CHARS_PER_PAGE via attached accent throws PdfTextGeometryError.
    const fullChunk = 'a'.repeat(4000);
    const chunkCount = Math.floor(PDF_TEXT_MAX_CHARS_PER_PAGE / 4000);
    const remainder = PDF_TEXT_MAX_CHARS_PER_PAGE - chunkCount * 4000;
    const fillerItems = Array.from({ length: chunkCount }, (_, i) => ({
      str: fullChunk,
      dir: 'ltr',
      transform: [10, 0, 0, 10, 50, 700 - i * 12],
      width: 400,
      height: 10,
      fontName: 'fText',
    }));
    if (remainder > 1) {
      fillerItems.push({ str: 'a'.repeat(remainder - 1), dir: 'ltr', transform: [10, 0, 0, 10, 50, 100], width: 400, height: 10, fontName: 'fText' });
    }
    const overflowItems = [
      ...fillerItems,
      { str: '\uE091', dir: 'ltr', transform: [20, 0, 0, 20, 100, 50], width: 8, height: 20, fontName: 'fOpen' },
      { str: 's', dir: 'ltr', transform: [20, 0, 0, 20, 100, 50], width: 10, height: 20, fontName: 'fText' },
    ];
    await expect(
      readPageContent({}, page, { items: overflowItems, styles: {} }, 1, new FontTable(), {
        readOperators: false,
        imageExtractor: null,
        unmappedMark: '',
      })
    ).rejects.toThrow(PdfTextGeometryError);
  });
});

describe('linePitch resistance to stacked math fractions and delimiters', () => {
  it('measures double-spaced prose pitch even when stacked fraction fragments sit at 0.67 em', () => {
    const lines: LayoutLine[] = [
      layoutLine('First line of a double-spaced scientific manuscript paragraph.', 100, 72, 540),
      layoutLine('Second line of the same double-spaced paragraph continues here.', 120, 72, 540),
      layoutLine('Third line of the paragraph introduces a displayed formula:', 140, 72, 540),
      layoutLine('4', 153, 280, 286),
      layoutLine('Ap = dz0', 159.7, 240, 290),
      layoutLine('3', 166.6, 280, 286),
      layoutLine('Fourth prose line resumes double-spaced body leading below.', 196, 72, 540),
      layoutLine('Fifth prose line confirms the measured leading stays at 20 pt.', 216, 72, 540),
    ];
    expect(linePitch(lines)).toBe(20);
  });
});
