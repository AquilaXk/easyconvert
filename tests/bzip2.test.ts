import { describe, it, expect, afterAll } from 'vitest';
import {
  compressBzip2,
  compressBzip2Async,
  decompressBzip2,
  encodeBzip2Block,
  joinBzip2Blocks,
  planBzip2Blocks,
} from '../src/lib/conversions/bzip2';
import { shutdownCpuPool } from '../src/lib/workers/cpu-pool';
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

describe('Bzip2 Pure TypeScript Implementation', () => {
  it('compresses data that can be verified by system /usr/bin/bzip2', () => {
    const originalText = 'Hello World! The quick brown fox jumps over the lazy dog. EasyConvert pure-TS bzip2 engine.';
    const inputBuf = Buffer.from(originalText, 'utf-8');
    const compressed = compressBzip2(inputBuf);

    expect(compressed.length).toBeGreaterThan(0);
    expect(compressed.subarray(0, 3).toString('ascii')).toBe('BZh');

    // Test with system bzip2
    const tmpDir = os.tmpdir();
    const tmpBz2 = path.join(tmpDir, `test-${Date.now()}.bz2`);
    fs.writeFileSync(tmpBz2, compressed);

    try {
      const decompressedSystem = cp.execSync(`/usr/bin/bzip2 -dc "${tmpBz2}"`).toString('utf-8');
      expect(decompressedSystem).toBe(originalText);
    } finally {
      if (fs.existsSync(tmpBz2)) fs.unlinkSync(tmpBz2);
    }
  });

  it('decompresses data compressed by system /usr/bin/bzip2', () => {
    const originalText = 'Universal File Conversion Testing string for Bzip2 decompression roundtrip.';
    const tmpDir = os.tmpdir();
    const tmpTxt = path.join(tmpDir, `test-in-${Date.now()}.txt`);
    fs.writeFileSync(tmpTxt, originalText);

    try {
      cp.execSync(`/usr/bin/bzip2 -f "${tmpTxt}"`);
      const bz2File = `${tmpTxt}.bz2`;
      const bz2Buf = fs.readFileSync(bz2File);
      const decompressed = decompressBzip2(bz2Buf);
      expect(decompressed.toString('utf-8')).toBe(originalText);
      fs.unlinkSync(bz2File);
    } finally {
      if (fs.existsSync(tmpTxt)) fs.unlinkSync(tmpTxt);
    }
  });

  afterAll(async () => {
    await shutdownCpuPool();
  });

  it('plans and joins RLE1 run boundaries and all 8 bit alignments identically to compressBzip2', () => {
    // Mix non-repeating runs (1..3 bytes) with long runs (4, 5, 254, 255, 256, 300) across two 900k RLE1 blocks.
    const pieces: Buffer[] = [];
    const specialRuns = [4, 5, 254, 255, 256, 300];
    let idx = 0;
    let rleEstimate = 0;
    while (rleEstimate < 960_000) {
      // Mostly 1..3 byte runs so ~1.1 MB raw crosses the 900k RLE1 block limit quickly even under V8 coverage.
      const len = idx % 64 === 0 ? specialRuns[(idx >> 6) % specialRuns.length] : (idx % 3) + 1;
      pieces.push(Buffer.alloc(len, ((idx * 37 + 1) % 251) + 1));
      rleEstimate += len < 4 ? len : 5 * Math.ceil(len / 255);
      idx++;
    }
    const input = Buffer.concat(pieces);
    const blocks = planBzip2Blocks(input);
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    expect(blocks[0].start).toBe(0);
    expect(blocks[blocks.length - 1].end).toBe(input.length);
    for (let i = 1; i < blocks.length; i++) {
      expect(blocks[i].start).toBe(blocks[i - 1].end);
    }

    const encoded = blocks.map((range) => encodeBzip2Block(input, range));
    const joined = joinBzip2Blocks(encoded);
    const direct = compressBzip2(input);
    expect(joined.equals(direct)).toBe(true);

    // Join 10 small blocks with varied bit lengths to cover every accumulator shift 0..7.
    const variedBlocks = Array.from({ length: 10 }, (_, blockIdx) => {
      const slice = Buffer.from(`block-${blockIdx}-${'xyz'.repeat(blockIdx + 3)}`);
      return encodeBzip2Block(slice, { start: 0, end: slice.length });
    });
    const shifts = new Set<number>();
    let accBits = 32; // 'BZh9'
    for (const b of variedBlocks) {
      shifts.add(accBits & 7);
      accBits += b.stream.bitLength;
    }
    expect(shifts.size).toBeGreaterThanOrEqual(4);
    const joinedVaried = joinBzip2Blocks(variedBlocks);
    const roundtripped = cp.execFileSync('bzip2', ['-dc'], { input: joinedVaried, maxBuffer: 1024 * 1024 });
    const expectedConcat = Buffer.concat(
      Array.from({ length: 10 }, (_, blockIdx) => Buffer.from(`block-${blockIdx}-${'xyz'.repeat(blockIdx + 3)}`))
    );
    expect(roundtripped.equals(expectedConcat)).toBe(true);
  });

  it('compresses a multi-slice all-zeros buffer asynchronously identically to compressBzip2', async () => {
    const zeros = Buffer.alloc(2 * 1024 * 1024);
    const asyncOut = await compressBzip2Async(zeros);
    const syncOut = compressBzip2(zeros);
    expect(asyncOut.equals(syncOut)).toBe(true);
    const restored = cp.execFileSync('bzip2', ['-dc'], { input: asyncOut, maxBuffer: 4 * 1024 * 1024 });
    expect(restored.equals(zeros)).toBe(true);
  });
});
