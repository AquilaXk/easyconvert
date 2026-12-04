import sharp from 'sharp';
import { reportConversionWarning } from './conversion-warnings';
import type { NormalizedImage } from './vendor/ezdwf/normalized';

/**
 * The pictures of a DWF sheet as PNG: PNG and JPEG data as it is, and the raw rows of the other encodings (`rgb`, `rgba`, `indexed`, `mapped`,
 * `bitonal_mapped`, top row first, as the ezdwf reader describes them) through the image library. A CCITT Group 3 or 4 picture is left out with a warning.
 */

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);
const RAW_LIMIT_PIXELS = 100_000_000;

function rawBuffer(image: NormalizedImage): { data: Buffer; channels: 1 | 3 | 4 } | null {
  const pixels = image.columns * image.rows;
  const data = Buffer.from(image.data);
  switch (image.format) {
    case 'rgb':
      return data.length === pixels * 3 ? { data, channels: 3 } : null;
    case 'rgba':
      return data.length === pixels * 4 ? { data, channels: 4 } : null;
    case 'indexed':
    case 'mapped': {
      if (data.length !== pixels || image.colorMap.length === 0) return null;
      const out = Buffer.alloc(pixels * 4);
      for (let index = 0; index < pixels; index += 1) {
        const color = image.colorMap[data[index]] ?? [0, 0, 0, 255];
        out.set(color, index * 4);
      }
      return { data: out, channels: 4 };
    }
    case 'bitonal_mapped': {
      const stride = Math.ceil(image.columns / 8);
      if (data.length !== stride * image.rows) return null;
      const colors = image.colorMap.length >= 2 ? image.colorMap : [[255, 255, 255, 255], [0, 0, 0, 255]];
      const out = Buffer.alloc(pixels * 4);
      for (let row = 0; row < image.rows; row += 1) {
        for (let column = 0; column < image.columns; column += 1) {
          const bit = (data[row * stride + (column >> 3)] >> (7 - (column & 7))) & 1;
          out.set(colors[bit], (row * image.columns + column) * 4);
        }
      }
      return { data: out, channels: 4 };
    }
    default:
      return null;
  }
}

/** The PNG of a picture of a sheet, or null (with a warning) when its encoding is not read. */
export async function imageToPng(image: NormalizedImage): Promise<Buffer | null> {
  const bytes = Buffer.from(image.data);
  try {
    if (bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return bytes;
    if (bytes.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE)) return await sharp(bytes).png().toBuffer();
    if (image.columns === 0 || image.rows === 0 || image.columns * image.rows > RAW_LIMIT_PIXELS) return null;
    const raw = rawBuffer(image);
    if (raw === null) {
      reportConversionWarning(`A picture of the sheet is stored as ${image.format} data, which is not drawn.`);
      return null;
    }
    return await sharp(raw.data, { raw: { width: image.columns, height: image.rows, channels: raw.channels } }).png().toBuffer();
  } catch {
    reportConversionWarning(`A picture of the sheet (${image.format}) could not be decoded and is not drawn.`);
    return null;
  }
}
