import { describe, expect, it } from 'vitest';
import { CCITT_MAX_COLUMNS, CCITTFaxDecoder, CcittFaxError, type CCITTFaxDecoderOptions } from '../src/lib/conversions/vendor/pdfjs-ccitt/ccitt';

/*
 * The CCITT fax decoder of pdf.js (src/lib/conversions/vendor/pdfjs-ccitt/, Apache-2.0, see its PROVENANCE.md). The Group 4 stream is the strip of a
 * 20 x 6 TIFF written by libtiff from a min-is-black bitmap. libtiff codes the pixel value 0 as a T.6 white run, so the T.6 black pixels (the 1 bits of
 * BlackIs1) are the pixels of value 255: the pattern below is that of the black runs, `#` for black.
 */
const BITMAP = ['##.#################', '###.........########', '####.###############', '#####.#############.', '######.#############', '....................'];
const GROUP4 = Buffer.from('26b91c18b3416c8e18b23826c8e082740dc0040040', 'hex');

const options = (overrides: Partial<CCITTFaxDecoderOptions>): CCITTFaxDecoderOptions => ({
  K: -1,
  EndOfLine: false,
  EncodedByteAlign: false,
  Columns: 20,
  Rows: 6,
  EndOfBlock: true,
  BlackIs1: true,
  ...overrides,
});

const sourceOf = (bytes: Uint8Array) => {
  let position = 0;
  return { next: (): number => (position < bytes.length ? bytes[position++] : -1) };
};

/** The rows the decoder gives, as text with `#` for a black pixel. */
function decodeRows(bytes: Uint8Array, decoderOptions: CCITTFaxDecoderOptions): string[] {
  const decoder = new CCITTFaxDecoder(sourceOf(bytes), decoderOptions);
  const stride = Math.ceil(decoderOptions.Columns / 8);
  const rows: string[] = [];
  for (let row = 0; row < decoderOptions.Rows; row += 1) {
    let text = '';
    for (let index = 0; index < stride; index += 1) {
      const byte = decoder.readNextChar();
      expect(byte).toBeGreaterThanOrEqual(0);
      for (let bit = 0; bit < 8 && text.length < decoderOptions.Columns; bit += 1) text += (byte >> (7 - bit)) & 1 ? '#' : '.';
    }
    rows.push(text);
  }
  return rows;
}

describe('CCITTFaxDecoder', () => {
  it('decodes a Group 4 strip to the bitmap that was encoded, black as 1', () => {
    expect(decodeRows(GROUP4, options({}))).toEqual(BITMAP);
  });

  it('gives the white pixels as 1 without BlackIs1', () => {
    const decoder = new CCITTFaxDecoder(sourceOf(GROUP4), options({ BlackIs1: false }));
    expect(decoder.readNextChar()).toBe(0b00100000);
    const white = new CCITTFaxDecoder(sourceOf(Buffer.from([0xf0, 0x01, 0x00, 0x10])), options({ BlackIs1: false, Columns: 8, Rows: 4 }));
    expect([white.readNextChar(), white.readNextChar()]).toEqual([0xff, 0xff]);
  });

  it('gives the bytes of the last row when the data ends with it, and -1 after them', () => {
    const decoder = new CCITTFaxDecoder(sourceOf(GROUP4), options({}));
    const bytes: number[] = [];
    for (let byte = decoder.readNextChar(); byte !== -1 && bytes.length < 100; byte = decoder.readNextChar()) bytes.push(byte);
    expect(bytes.length).toBe(3 * 6);
    expect(decoder.readNextChar()).toBe(-1);
  });

  it('counts the codes it could not read and decodes the rest of the row', () => {
    const decoder = new CCITTFaxDecoder(sourceOf(Buffer.from([0x00, 0x00, 0x00])), options({ Rows: 1 }));
    expect(decoder.readNextChar()).toBe(0);
    expect(decoder.badCodes).toBe(1);
  });

  it('reads bits and one-dimensional rows from the first bit when StartAtFirstBit is set', () => {
    // Method 01, then a row of 20 pixels: white 3 (1000), black 2 (11), white 15 (110101), and padding.
    const bits = '01' + '1000' + '11' + '110101' + '000000';
    const data = Buffer.from(bits.match(/.{8}/g)?.map((byte) => Number.parseInt(byte, 2)) ?? []);
    const decoder = new CCITTFaxDecoder(sourceOf(data), options({ K: 0, StartAtFirstBit: true }));
    expect(decoder.hasBits()).toBe(true);
    expect(decoder.readBits(2)).toBe(1);
    const last = decoder.readRunLengthRow();
    expect(last).toBe(2);
    expect(Array.from(decoder.codingLine.subarray(0, last + 1))).toEqual([3, 5, 20]);
    expect(decoder.readBits(6)).toBe(0);
    expect(decoder.hasBits()).toBe(false);
    expect(decoder.readBits(3)).toBe(0);
    // Without the option the constructor skips a leading end-of-line code (000000000001), as it does for a Group 3 stream.
    const eol = Buffer.from([0x00, 0x1c]);
    expect(new CCITTFaxDecoder(sourceOf(eol), options({ K: 0 })).readBits(4)).toBe(0b1100);
    expect(new CCITTFaxDecoder(sourceOf(eol), options({ K: 0, StartAtFirstBit: true })).readBits(4)).toBe(0);
  });

  it('refuses the options it has no buffer for with a typed error', () => {
    for (const bad of [{ Columns: 0 }, { Columns: CCITT_MAX_COLUMNS + 1 }, { Columns: 1.5 }, { Rows: -1 }, { K: 0.5 }]) {
      expect(() => new CCITTFaxDecoder(sourceOf(GROUP4), options(bad))).toThrow(CcittFaxError);
    }
    expect(() => new CCITTFaxDecoder({} as never, options({}))).toThrow(CcittFaxError);
  });
});
