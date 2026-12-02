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
});
