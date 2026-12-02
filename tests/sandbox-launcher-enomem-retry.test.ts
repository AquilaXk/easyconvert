import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const directSpy = vi.hoisted(() => ({
  failWithEnomem: false,
  directCalls: 0,
}));

vi.mock('../src/lib/security/process-sandbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/security/process-sandbox')>();
  return {
    ...actual,
    executeSandboxedBinary: async (...args: Parameters<typeof actual.executeSandboxedBinary>) => {
      directSpy.directCalls++;
      if (directSpy.failWithEnomem) {
        const err = new Error('spawn ENOMEM') as NodeJS.ErrnoException;
        err.code = 'ENOMEM';
        throw err;
      }
      return actual.executeSandboxedBinary(...args);
    },
  };
});

import {
  launchSandboxedBinary,
  sandboxLauncherState,
  startSandboxLauncher,
  stopSandboxLauncher,
} from '../src/lib/security/sandbox-launcher';

describe('sandbox launcher ENOMEM fallback', () => {
  beforeAll(async () => {
    expect(await startSandboxLauncher({ idleMs: 0 })).toBe(true);
  }, 60_000);

  afterAll(() => {
    directSpy.failWithEnomem = false;
    vi.restoreAllMocks();
    stopSandboxLauncher();
  });

  it('retries via the pre-warmed helper when direct fork throws ENOMEM under modest RSS or large expectedOutputBytes', async () => {
    const helperPid = sandboxLauncherState().pid;
    expect(helperPid).toBeGreaterThan(0);

    // 1. Modest RSS below BASELINE_RESIDENT_BYTES (launchPays = false) while virtual memory pressure causes direct ENOMEM.
    const rssSpy = vi.spyOn(process.memoryUsage, 'rss').mockReturnValue(64 * 1024 * 1024);
    directSpy.failWithEnomem = true;
    directSpy.directCalls = 0;
    try {
      const resLowRss = await launchSandboxedBinary('/bin/sh', ['-c', 'echo $PPID'], {
        networkIsolated: false,
        expectedOutputBytes: 0,
      });
      expect(directSpy.directCalls).toBe(1);
      expect(Number.parseInt(resLowRss.stdout.toString('utf8').trim(), 10)).toBe(helperPid);

      // 2. High RSS with large expectedOutputBytes (launchPays = false) still falls back to the helper on ENOMEM.
      rssSpy.mockReturnValue(512 * 1024 * 1024);
      const resLargeOut = await launchSandboxedBinary('/bin/sh', ['-c', 'echo $PPID'], {
        networkIsolated: false,
        expectedOutputBytes: 512 * 1024 * 1024,
        autoStart: false,
      });
      expect(directSpy.directCalls).toBe(2);
      expect(Number.parseInt(resLargeOut.stdout.toString('utf8').trim(), 10)).toBe(helperPid);
    } finally {
      directSpy.failWithEnomem = false;
      rssSpy.mockRestore();
    }
  });

  it('rethrows ENOMEM fail-closed when the launcher is turned off or stopped with autoStart: false', async () => {
    const rssSpy = vi.spyOn(process.memoryUsage, 'rss').mockReturnValue(64 * 1024 * 1024);
    directSpy.failWithEnomem = true;
    try {
      vi.stubEnv('SANDBOX_LAUNCHER', 'off');
      await expect(
        launchSandboxedBinary('/bin/sh', ['-c', 'echo never'], { networkIsolated: false, expectedOutputBytes: 0 })
      ).rejects.toMatchObject({ code: 'ENOMEM', message: 'spawn ENOMEM' });
      vi.unstubAllEnvs();

      stopSandboxLauncher();
      await expect(
        launchSandboxedBinary('/bin/sh', ['-c', 'echo never'], {
          networkIsolated: false,
          expectedOutputBytes: 0,
          autoStart: false,
        })
      ).rejects.toMatchObject({ code: 'ENOMEM', message: 'spawn ENOMEM' });
    } finally {
      vi.unstubAllEnvs();
      directSpy.failWithEnomem = false;
      rssSpy.mockRestore();
      await startSandboxLauncher({ idleMs: 0 });
    }
  });

  it('recovers preferDirect engine and AVIF version probes through the ready helper when direct fork throws ENOMEM', async () => {
    const { installedEngineVersion, resetEngineVersionProbes } = await import('../src/worker/engine-registry');
    const { resetNativeBinaryCache } = await import('../src/worker/engines');
    const { findAvifenc } = await import('../src/lib/conversions/avif-cli');

    const helperPid = sandboxLauncherState().pid;
    expect(helperPid).toBeGreaterThan(0);

    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-probe-enomem-'));
    const pdftoppmShim = path.join(scratch, 'pdftoppm');
    const avifencShim = path.join(scratch, 'avifenc');
    const popplerPpidFile = path.join(scratch, 'poppler.ppid');
    const avifPpidFile = path.join(scratch, 'avif.ppid');
    fs.writeFileSync(pdftoppmShim, `#!/bin/sh\nprintf "%s" "$PPID" > '${popplerPpidFile}'\necho "pdftoppm version 24.02.0" >&2\n`, { mode: 0o755 });
    fs.writeFileSync(avifencShim, `#!/bin/sh\nprintf "%s" "$PPID" > '${avifPpidFile}'\necho "Version: 1.4.2 (dav1d [dec], aom [enc])"\n`, { mode: 0o755 });

    const rssSpy = vi.spyOn(process.memoryUsage, 'rss').mockReturnValue(1024 * 1024 * 1024);
    const prevPpm = process.env.PDFTOPPM_PATH;
    vi.stubEnv('SANDBOX_CONFINE_FILES', 'false');
    process.env.PDFTOPPM_PATH = pdftoppmShim;
    resetNativeBinaryCache();
    resetEngineVersionProbes();

    try {
      // Without ENOMEM, preferDirect runs in the parent and does not increment launched.
      directSpy.failWithEnomem = false;
      directSpy.directCalls = 0;
      const beforeDirect = sandboxLauncherState().launched;
      const directRes = await launchSandboxedBinary('/bin/sh', ['-c', 'echo $PPID'], {
        networkIsolated: false,
        expectedOutputBytes: 0,
        autoStart: false,
        preferDirect: true,
      });
      expect(directSpy.directCalls).toBe(1);
      expect(sandboxLauncherState().launched).toBe(beforeDirect);
      expect(Number.parseInt(directRes.stdout.toString('utf8').trim(), 10)).toBe(process.pid);

      // With ENOMEM on direct fork, both version probes retry via the pre-warmed helper and succeed.
      directSpy.failWithEnomem = true;
      directSpy.directCalls = 0;
      const beforeEnomem = sandboxLauncherState().launched;

      expect(await installedEngineVersion('poppler')).toBe('24.02.0');
      expect(await findAvifenc({ ...process.env, AVIFENC_PATH: avifencShim })).toBe(avifencShim);

      expect(directSpy.directCalls).toBe(2);
      expect(sandboxLauncherState().launched).toBe(beforeEnomem + 2);
      const popplerPpid = Number.parseInt(fs.readFileSync(popplerPpidFile, 'utf8').trim(), 10);
      const avifPpid = Number.parseInt(fs.readFileSync(avifPpidFile, 'utf8').trim(), 10);
      expect(popplerPpid).not.toBe(process.pid);
      expect(avifPpid).not.toBe(process.pid);
      if (process.platform !== 'linux') {
        expect(popplerPpid).toBe(helperPid);
        expect(avifPpid).toBe(helperPid);
      }
    } finally {
      directSpy.failWithEnomem = false;
      rssSpy.mockRestore();
      vi.unstubAllEnvs();
      if (prevPpm === undefined) delete process.env.PDFTOPPM_PATH;
      else process.env.PDFTOPPM_PATH = prevPpm;
      resetNativeBinaryCache();
      resetEngineVersionProbes();
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }, 30_000);
});
