import sharp from 'sharp';
import { assertEncodedImageWithinLimit, openLimitedSharp, rethrowInputPixelLimit } from '../image-input-limits';
import { reportConversionWarning } from '../conversion-warnings';
import { MAX_SKETCH_IMAGE_PIXELS } from './sketch-limits';

/** A picture of the drawing ready for an SVG `<image>`: a data URI of a PNG or a JPEG, and its size in pixels. */
export interface SketchPicture {
  href: string;
  width: number;
  height: number;
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const PNM_ASCII_FIRST = 0x31; // '1'
const PNM_ASCII_LAST = 0x36; // '6'
const MAX_PNM_VALUE = 255;
const MIN_PNM_HEADER_FIELDS = 3;
const SPACE = new Set([0x20, 0x09, 0x0a, 0x0d, 0x0b, 0x0c]);
const COMMENT = 0x23;
const LINE_FEED = 0x0a;
const GRAY_CHANNELS = 1;
const RGB_CHANNELS = 3;
const PNM_BINARY_PIXMAP = 6;
const PNM_BINARY_GRAYMAP = 5;
const PNM_ASCII_PIXMAP = 3;
const PNM_ASCII_GRAYMAP = 2;

function startsWith(bytes: Buffer, prefix: readonly number[]): boolean {
  return prefix.every((byte, index) => bytes[index] === byte);
}

function dataUri(mime: string, bytes: Buffer): string {
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

/** Counts the pixels of the pictures of one drawing against the limit of the whole. */
export class PictureBudget {
  private pixels = 0;

  charge(width: number, height: number): boolean {
    this.pixels += width * height;
    return this.pixels <= MAX_SKETCH_IMAGE_PIXELS;
  }
}

interface PnmImage {
  width: number;
  height: number;
  channels: number;
  pixels: Buffer;
}

/** Reads the header of a Netpbm file: the magic, then width, height and (but for a bitmap) the maximum value, with `#` comments between. */
function readPnmHeader(bytes: Buffer): { kind: number; fields: number[]; dataStart: number } | null {
  const kind = bytes[1] - 0x30;
  const wanted = kind === 1 || kind === 4 ? 2 : MIN_PNM_HEADER_FIELDS;
  const fields: number[] = [];
  let at = 2;
  while (fields.length < wanted && at < bytes.length) {
    if (bytes[at] === COMMENT) {
      while (at < bytes.length && bytes[at] !== LINE_FEED) at++;
    } else if (SPACE.has(bytes[at])) {
      at++;
    } else {
      const start = at;
      while (at < bytes.length && !SPACE.has(bytes[at]) && bytes[at] !== COMMENT) at++;
      const value = Number(bytes.toString('latin1', start, at));
      if (!Number.isInteger(value) || value < 0) return null;
      fields.push(value);
    }
  }
  return fields.length === wanted ? { kind, fields, dataStart: at + 1 } : null;
}

function asciiSamples(bytes: Buffer, from: number, count: number): Buffer | null {
  const out = Buffer.alloc(count);
  const tokens = bytes.toString('latin1', from).split(/\s+/).filter((token) => token !== '' && !token.startsWith('#'));
  if (tokens.length < count) return null;
  for (let i = 0; i < count; i++) out[i] = Math.min(MAX_PNM_VALUE, Number(tokens[i]) || 0);
  return out;
}

/** The 8-bit graymaps and pixmaps of Netpbm (P2, P3, P5, P6), the pictures the oldest Sketch files carry; a bitmap or a deeper sample is not read. */
function readPnm(bytes: Buffer): PnmImage | null {
  const header = readPnmHeader(bytes);
  if (!header || header.fields.length < MIN_PNM_HEADER_FIELDS || header.fields[2] > MAX_PNM_VALUE || header.fields[2] === 0) return null;
  const [width, height] = header.fields;
  const channels = header.kind === PNM_BINARY_PIXMAP || header.kind === PNM_ASCII_PIXMAP ? RGB_CHANNELS : GRAY_CHANNELS;
  const count = width * height * channels;
  if (width === 0 || height === 0 || width * height > MAX_SKETCH_IMAGE_PIXELS) return null;
  const binary = header.kind === PNM_BINARY_PIXMAP || header.kind === PNM_BINARY_GRAYMAP;
  const ascii = header.kind === PNM_ASCII_PIXMAP || header.kind === PNM_ASCII_GRAYMAP;
  if (!binary && !ascii) return null;
  const pixels = binary ? bytes.subarray(header.dataStart, header.dataStart + count) : asciiSamples(bytes, header.dataStart, count);
  return pixels && pixels.length === count ? { width, height, channels, pixels } : null;
}

async function pngOfPnm(bytes: Buffer, budget: PictureBudget): Promise<SketchPicture | null> {
  const image = readPnm(bytes);
  if (!image || !budget.charge(image.width, image.height)) return null;
  const png = await sharp(image.pixels, { raw: { width: image.width, height: image.height, channels: image.channels as 1 | 3 } }).png().toBuffer();
  return { href: dataUri('image/png', png), width: image.width, height: image.height };
}

/** A JPEG that holds CMYK or YCCK samples is redrawn as RGB: an SVG renderer draws such a file in the wrong colours or not at all. */
async function jpegPicture(bytes: Buffer, space: string | undefined, size: { width: number; height: number }): Promise<SketchPicture> {
  if (space !== 'cmyk') return { href: dataUri('image/jpeg', bytes), ...size };
  const png = await openLimitedSharp(bytes).toColourspace('srgb').png().toBuffer();
  return { href: dataUri('image/png', png), ...size };
}

/** The picture of the bytes of a `bm` record, or null when the bytes are no picture this reader draws (the picture is then left out). */
export async function prepareSketchPicture(bytes: Buffer, budget: PictureBudget): Promise<SketchPicture | null> {
  try {
    if (bytes[0] === 0x50 && bytes[1] >= PNM_ASCII_FIRST && bytes[1] <= PNM_ASCII_LAST) return await pngOfPnm(bytes, budget);
    const isPng = startsWith(bytes, PNG_MAGIC);
    if (!isPng && !startsWith(bytes, JPEG_MAGIC)) return null;
    const meta = await assertEncodedImageWithinLimit(bytes);
    const size = { width: meta.width as number, height: meta.height as number };
    if (!budget.charge(size.width, size.height)) return null;
    return isPng ? { href: dataUri('image/png', bytes), ...size } : await jpegPicture(bytes, meta.space, size);
  } catch (error) {
    rethrowInputPixelLimit(error);
    reportConversionWarning(`A picture of the drawing could not be decoded and is left out: ${error instanceof Error ? error.message : 'unreadable'}.`);
    return null;
  }
}
