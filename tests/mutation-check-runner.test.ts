import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyMutant,
  collectMutants,
  DEFAULT_MUTATION_TARGETS,
  runMutationTarget,
} from '../scripts/run-mutation-check';

const ROOT = path.resolve(__dirname, '..');

describe('AST mutation runner (`scripts/run-mutation-check.ts`)', () => {
  it('enumerates equality, boundary, logical, and boolean mutants while skipping type annotations and imports', () => {
    const sample = [
      `import type { Foo } from './types';`,
      `export type Limit = { ok: true };`,
      `export function allowed(n: number, flag: boolean): boolean {`,
      `  if (n <= 10 && flag === true) return true;`,
      `  return false;`,
      `}`,
    ].join('\n');

    const mutants = collectMutants('sample.ts', sample, 32);
    expect(mutants.map((m) => [m.kind, m.original, m.replacement])).toEqual([
      ['logical', '&&', '||'],
      ['boundary', '<=', '<'],
      ['equality', '===', '!=='],
      ['boolean', 'true', 'false'],
      ['boolean', 'true', 'false'],
      ['boolean', 'false', 'true'],
    ]);

    const firstApplied = applyMutant(sample, mutants[0]);
    expect(firstApplied).toContain('if (n <= 10 || flag === true)');
    expect(firstApplied).toContain('export type Limit = { ok: true };');

    // Enforces maxMutants hard ceiling.
    expect(collectMutants('sample.ts', sample, 2)).toHaveLength(2);
  });

  it('references existing source and test files in DEFAULT_MUTATION_TARGETS with strict kill-rate floors', () => {
    expect(DEFAULT_MUTATION_TARGETS.length).toBeGreaterThanOrEqual(3);
    for (const target of DEFAULT_MUTATION_TARGETS) {
      expect(fs.existsSync(path.join(ROOT, target.sourceFile)), target.sourceFile).toBe(true);
      expect(target.testFiles.length).toBeGreaterThan(0);
      for (const testFile of target.testFiles) {
        expect(fs.existsSync(path.join(ROOT, testFile)), testFile).toBe(true);
      }
      expect(target.minKillRate).toBeGreaterThanOrEqual(0.8);
      expect(target.minKillRate).toBeLessThanOrEqual(1);
    }
  });

  it('kills mutants under a strong test and fails closed when a mutant survives under a weak test', () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ec-mut-selftest-'));
    try {
      const targetSrc = path.join(scratch, 'guard.ts');
      const strongTest = path.join(scratch, 'guard.strong.test.ts');
      const weakTest = path.join(scratch, 'guard.weak.test.ts');

      fs.writeFileSync(
        targetSrc,
        `export function withinLimit(count: number): boolean {\n  return count <= 5;\n}\n`,
        'utf8'
      );
      fs.writeFileSync(
        strongTest,
        [
          `import { expect, it } from 'vitest';`,
          `import { withinLimit } from ${JSON.stringify(targetSrc)};`,
          `it('enforces exact boundary 5', () => {`,
          `  expect(withinLimit(5)).toBe(true);`,
          `  expect(withinLimit(6)).toBe(false);`,
          `});`,
        ].join('\n'),
        'utf8'
      );
      fs.writeFileSync(
        weakTest,
        [
          `import { expect, it } from 'vitest';`,
          `import { withinLimit } from ${JSON.stringify(targetSrc)};`,
          `it('misses boundary 5', () => {`,
          `  expect(withinLimit(4)).toBe(true);`,
          `  expect(withinLimit(6)).toBe(false);`,
          `});`,
        ].join('\n'),
        'utf8'
      );

      // Strong test kills the `<= -> <` mutant.
      const strongReport = runMutationTarget(
        { sourceFile: targetSrc, testFiles: [strongTest], minKillRate: 1.0, maxMutants: 4 },
        { rootDir: ROOT, timeoutMs: 20_000 }
      );
      expect(strongReport.baselinePassed).toBe(true);
      expect(strongReport.total).toBe(1);
      expect(strongReport.killed).toBe(1);
      expect(strongReport.survived).toBe(0);
      expect(strongReport.passed).toBe(true);

      // Weak test misses boundary 5, so the `<= -> <` mutant survives and runner fails closed.
      const weakReport = runMutationTarget(
        { sourceFile: targetSrc, testFiles: [weakTest], minKillRate: 1.0, maxMutants: 4 },
        { rootDir: ROOT, timeoutMs: 20_000 }
      );
      expect(weakReport.baselinePassed).toBe(true);
      expect(weakReport.total).toBe(1);
      expect(weakReport.killed).toBe(0);
      expect(weakReport.survived).toBe(1);
      expect(weakReport.passed).toBe(false);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }, 30_000);
});
