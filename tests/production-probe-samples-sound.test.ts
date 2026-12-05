import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadSample, needsSoundCheck, type SampleCandidate } from '../bench/production/samples';
import { requireOracleTool } from './helpers/differential-oracle';

/**
 * A video -> audio pair of the production probe takes a sample that has a sound stream (bench/production/samples.ts): a clip
 * without one is refused by the service, and the probe would count that refusal against the service.
 */

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'probe-sound-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function fixture(name: string): SampleCandidate {
  const file = path.join(dir, name);
  return { id: name, origin: 'fixture', bytes: 1, format: 'mp4', emptyInput: false, path: file };
}

describe('loading a sample that suits its pairs', () => {
  it('skips a file the check turns down and takes the next one, listing the reason', async () => {
    const silent = fixture('a.mp4');
    const sound = fixture('b.mp4');
    writeFileSync(silent.path!, 'a');
    writeFileSync(sound.path!, 'b');
    const result = await loadSample([silent, sound], { cacheDir: dir, attempts: 3, unsuitable: (file) => (file === silent.path ? 'no audio stream for an audio target' : null) });
    expect(result.sample?.candidate.id).toBe('b.mp4');
    expect(result.unavailable).toEqual([]);
    expect(result.unsuitable).toEqual([{ file: 'a.mp4', reason: 'no audio stream for an audio target' }]);
  });

  it('passes over more unsuitable files than the read attempts allow, and leaves the corpus reachable when none suits', async () => {
    const files = ['c1.mp4', 'c2.mp4', 'c3.mp4', 'c4.mp4'].map((name) => {
      const candidate = fixture(name);
      writeFileSync(candidate.path!, name);
      return candidate;
    });
    const last = files[3].path;
    const found = await loadSample(files, { cacheDir: dir, attempts: 3, unsuitable: (file) => (file === last ? null : 'no audio stream for an audio target') });
    expect(found.sample?.candidate.id).toBe('c4.mp4');
    expect(found.unsuitable.map((entry) => entry.file)).toEqual(['c1.mp4', 'c2.mp4', 'c3.mp4']);
    const none = await loadSample(files, { cacheDir: dir, attempts: 3, unsuitable: () => 'no audio stream for an audio target' });
    expect(none.sample).toBeNull();
    expect(none.unavailable).toEqual([]);
    expect(none.unsuitable).toHaveLength(4);
  });

  it('passes every file when ffprobe is not installed', () => {
    expect(needsSoundCheck('')).toBeUndefined();
  });

  it('tells a clip with sound from one without, read by ffprobe', () => {
    const ffmpeg = requireOracleTool('ffmpeg');
    const check = needsSoundCheck(requireOracleTool('ffprobe'))!;
    const silent = path.join(dir, 'silent.mp4');
    const sound = path.join(dir, 'sound.mp4');
    const video = ['-f', 'lavfi', '-i', 'color=c=blue:s=64x64:d=0.5'];
    execFileSync(ffmpeg, ['-v', 'error', '-y', ...video, '-pix_fmt', 'yuv420p', silent]);
    execFileSync(ffmpeg, ['-v', 'error', '-y', ...video, '-f', 'lavfi', '-i', 'sine=d=0.5', '-pix_fmt', 'yuv420p', '-shortest', sound]);
    expect(check(silent)).toBe('no audio stream for an audio target');
    expect(check(sound)).toBeNull();
  });
});
