/**
 * RFC 2083 §6 scanline filter selection for 8-bit indexed PNG rasters using a single-pass
 * Shannon entropy heuristic: evaluates all five PNG filters (None=0, Sub=1, Up=2, Average=3,
 * Paeth=4) per scanline and emits the scanline whose byte histogram (including the filter byte)
 * maximizes the integer piecewise-linear `n * log2(n)` score (minimum entropy).
 */

const FILTER_NONE = 0;
const FILTER_COUNT = 5;
const BYTE_CARDINALITY = 256;

/** Integer piecewise-linear approximation of `n * log2(n)` for `n >= 1`. */
function nLog2Approx(n: number): number {
  const floorLog2 = 31 - Math.clz32(n);
  return n * floorLog2 + ((n - (1 << floorLog2)) << 1);
}

/** RFC 2083 §6.6 Paeth predictor for 1-byte-per-pixel indexed scanlines. */
function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const da = Math.abs(p - a);
  const db = Math.abs(p - b);
  const dc = Math.abs(p - c);
  if (da <= db && da <= dc) return a;
  return db <= dc ? b : c;
}

/** Encodes `indices` (`width * height` bytes) into filtered PNG scanlines (`(width + 1) * height` bytes). */
export function filterRowsByEntropy(indices: Uint8Array, width: number, height: number): Buffer {
  const stride = width + 1;
  const scanlines = Buffer.alloc(stride * height);
  const counts = new Uint32Array(FILTER_COUNT * BYTE_CARDINALITY);
  const zeroRow = new Uint8Array(width);
  const filteredBuf = new Uint8Array((FILTER_COUNT - 1) * width);

  const scoreLut = new Uint32Array(width + 2);
  for (let n = 1; n <= width + 1; n += 1) {
    scoreLut[n] = nLog2Approx(n);
  }

  const upBase = width;
  const avgBase = width * 2;
  const paethBase = width * 3;

  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    const prevRow = y === 0 ? zeroRow : indices.subarray(rowOff - width, rowOff);
    const dstOff = y * stride + 1;

    counts.fill(0);
    let anyNonZero = 0;
    let left = 0;
    let upperLeft = 0;

    for (let x = 0; x < width; x += 1) {
      const cur = indices[rowOff + x];
      const up = prevRow[x];
      anyNonZero |= cur;

      const fSub = (cur - left) & 0xff;
      const fUp = (cur - up) & 0xff;
      const fAvg = (cur - ((left + up) >> 1)) & 0xff;
      const fPaeth = (cur - paethPredictor(left, up, upperLeft)) & 0xff;

      filteredBuf[x] = fSub;
      filteredBuf[upBase + x] = fUp;
      filteredBuf[avgBase + x] = fAvg;
      filteredBuf[paethBase + x] = fPaeth;

      counts[cur] += 1;
      counts[BYTE_CARDINALITY + fSub] += 1;
      counts[BYTE_CARDINALITY * 2 + fUp] += 1;
      counts[BYTE_CARDINALITY * 3 + fAvg] += 1;
      counts[BYTE_CARDINALITY * 4 + fPaeth] += 1;

      left = cur;
      upperLeft = up;
    }

    if (anyNonZero === 0) continue;

    let bestFilter = FILTER_NONE;
    let bestScore = -1;
    for (let f = 0; f < FILTER_COUNT; f += 1) {
      const histBase = f * BYTE_CARDINALITY;
      counts[histBase + f] += 1;
      let totalScore = 0;
      for (let sym = 0; sym < BYTE_CARDINALITY; sym += 1) {
        const freq = counts[histBase + sym];
        if (freq !== 0) totalScore += scoreLut[freq];
      }
      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestFilter = f;
      }
    }

    scanlines[dstOff - 1] = bestFilter;
    if (bestFilter === FILTER_NONE) {
      scanlines.set(indices.subarray(rowOff, rowOff + width), dstOff);
    } else {
      const srcBase = (bestFilter - 1) * width;
      scanlines.set(filteredBuf.subarray(srcBase, srcBase + width), dstOff);
    }
  }

  return scanlines;
}
