import crypto from 'node:crypto';
import Redis from 'ioredis';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as v1WatchesGet, POST as v1WatchesPost } from '../src/app/api/v1/watched-sources/route';
import {
  DELETE as v1WatchDelete,
  GET as v1WatchGet,
  PATCH as v1WatchPatch,
} from '../src/app/api/v1/watched-sources/[id]/route';
import { POST as v1WatchPoll } from '../src/app/api/v1/watched-sources/[id]/poll/route';
import { GET as getOpenApi } from '../src/app/api/v1/openapi.json/route';
import { redisKeyStore } from '../src/lib/api-keys/redis-key-store';
import { eraseAccount, planAccountErasure } from '../src/lib/auth/erase-account';
import { userStore } from '../src/lib/auth/user-store';
import { FREE_DAILY_CREDITS } from '../src/lib/plan-limits';
import { TERMS_VERSION } from '../src/lib/legal/documents';
import { presetStore } from '../src/lib/presets';
import { graphScheduler } from '../src/lib/queue/graph';
import { resetLocalSweepLocksForTests } from '../src/lib/redis/leader-lock';
import { S3StorageAdapter } from '../src/lib/storage/adapters/s3';
import { credentialsVault } from '../src/lib/storage/credentials-vault';
import {
  hasWatchLoopRisk,
  listWatchedSourceFiles,
  MAX_CONSECUTIVE_FAILURES,
  MAX_FILES_PER_WATCH_LISTING,
  MAX_JOBS_PER_WATCH_TICK,
  MAX_SEEN_KEYS_PER_WATCH,
  MAX_WATCHED_SOURCES_PER_ACCOUNT,
  MAX_WATCHED_SOURCES_PER_WORKER_TICK,
  pollWatchedSource,
  readWatchedSourcesPollSettings,
  runWatchedSourcesPollTick,
  startWatchedSourcesPoller,
  stopWatchedSourcesPoller,
  watchedSourceStore,
} from '../src/lib/watched-sources';

const BASE_URL = 'http://localhost:3000';

async function createAccount(label: string, tier: 'free' | 'paid' = 'paid') {
  const user = await userStore.createUser({
    email: `${label}-${crypto.randomUUID()}@watched.test`,
    name: `Watch ${label}`,
    tier,
    emailVerified: true,
    acceptedTermsVersion: TERMS_VERSION,
  });
  const generated = await redisKeyStore.generateApiKey(user.id, `${label}-key`, { scopes: ['*'] });
  return { user, apiKey: generated.secretKey };
}

function jsonRequest(pathname: string, method: string, apiKey: string, body?: unknown): NextRequest {
  return new NextRequest(`${BASE_URL}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
}

async function storeS3Cred(userId: string, bucket: string): Promise<string> {
  return credentialsVault.store(userId, {
    type: 's3',
    bucket,
    accessKeyId: 'AKIAWATCH1234567890',
    secretAccessKey: 'watch-secret-access-key',
    region: 'us-east-1',
  });
}

function buildS3ListXml(items: ReadonlyArray<{ key: string; size: number }>, truncated = false): string {
  const contents = items
    .map((item) => `<Contents><Key>${item.key}</Key><Size>${item.size}</Size></Contents>`)
    .join('');
  const token = truncated ? '<NextContinuationToken>tok-next</NextContinuationToken>' : '';
  return `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>${truncated ? 'true' : 'false'}</IsTruncated>${token}${contents}</ListBucketResult>`;
}

describe('Watched Sources API, infinite-loop guard, quota enforcement, and worker poller', () => {
  beforeEach(() => {
    redisKeyStore.setRedisClient(null);
    redisKeyStore.resetStore();
    userStore.setRedisClient(null);
    userStore.resetStore();
    presetStore.setRedisClient(null);
    presetStore.resetStore();
    watchedSourceStore.setRedisClient(null);
    watchedSourceStore.resetStore();
    resetLocalSweepLocksForTests();
    vi.stubEnv('TRUSTED_PROXIES', '127.0.0.1/32');
    vi.stubEnv('JOB_SECRET_KEK', 'k'.repeat(64));
    vi.stubEnv('WEBHOOK_SECRET_KEK', 'w'.repeat(64));
  });

  afterEach(() => {
    stopWatchedSourcesPoller();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    watchedSourceStore.setRedisClient(null);
    watchedSourceStore.resetStore();
    presetStore.setRedisClient(null);
    presetStore.resetStore();
  });

  it('validates CRUD lifecycle, credential ownership, http exclusion, SSRF webhook blocking, and 20-source cap', async () => {
    const owner = await createAccount('owner');
    const foreign = await createAccount('foreign');
    const srcCred = await storeS3Cred(owner.user.id, 'src-bucket');
    const destCred = await storeS3Cred(owner.user.id, 'dest-bucket');
    const foreignCred = await storeS3Cred(foreign.user.id, 'foreign-bucket');
    const httpCred = await credentialsVault.store(owner.user.id, { type: 'http', url: 'https://93.184.215.14/hook' });

    // 1. Refuse foreign credentials, non-listable http credentials, and private webhook URLs.
    expect(
      (await v1WatchesPost(
        jsonRequest('/api/v1/watched-sources', 'POST', owner.apiKey, {
          name: 'Foreign cred',
          source: { credentialId: foreignCred, prefix: 'in/' },
          action: { targetFormat: 'json' },
          destination: { credentialId: destCred, prefix: 'out/' },
        })
      )).status
    ).toBe(400);

    expect(
      (await v1WatchesPost(
        jsonRequest('/api/v1/watched-sources', 'POST', owner.apiKey, {
          name: 'HTTP cred',
          source: { credentialId: httpCred, prefix: 'in/' },
          action: { targetFormat: 'json' },
          destination: { credentialId: destCred, prefix: 'out/' },
        })
      )).status
    ).toBe(400);

    const ssrfRes = await v1WatchesPost(
      jsonRequest('/api/v1/watched-sources', 'POST', owner.apiKey, {
        name: 'Loopback webhook',
        source: { credentialId: srcCred, prefix: 'in/' },
        action: { targetFormat: 'json' },
        destination: { credentialId: destCred, prefix: 'out/' },
        webhookUrl: 'http://127.0.0.1:8080/hook',
      })
    );
    expect(ssrfRes.status).toBe(400);
    expect((await ssrfRes.json()).code).toBe('watched_source_webhook_blocked');

    // 2. Refuse inline secret inside action.options.
    const secretActionRes = await v1WatchesPost(
      jsonRequest('/api/v1/watched-sources', 'POST', owner.apiKey, {
        name: 'Inline password',
        source: { credentialId: srcCred, prefix: 'in/' },
        action: { targetFormat: 'pdf', options: { protect: { userPassword: 'secret' } } },
        destination: { credentialId: destCred, prefix: 'out/' },
      })
    );
    expect(secretActionRes.status).toBe(400);
    expect((await secretActionRes.json()).code).toBe('watched_source_secret_forbidden');

    // 3. Create valid watched source -> 201, get/list/patch/delete with 404 isolation.
    const createRes = await v1WatchesPost(
      jsonRequest('/api/v1/watched-sources', 'POST', owner.apiKey, {
        name: 'Invoices Watcher',
        source: { credentialId: srcCred, prefix: 'incoming/', includeExtensions: ['csv'] },
        action: { targetFormat: 'json', options: { delimiter: ',' } },
        destination: { credentialId: destCred, prefix: 'converted/' },
        pollIntervalSeconds: 120,
        webhookUrl: 'https://93.184.215.14/watched-hook',
      })
    );
    expect(createRes.status).toBe(201);
    const createdBody = await createRes.json();
    const watchId = createdBody.watchedSource.id as string;
    expect(watchId).toMatch(/^ws_[a-f0-9]{32}$/);
    expect(createdBody.watchedSource.pollIntervalSeconds).toBe(120);

    expect((await v1WatchesGet(jsonRequest('/api/v1/watched-sources', 'GET', owner.apiKey))).status).toBe(200);
    expect(
      (await v1WatchGet(jsonRequest(`/api/v1/watched-sources/${watchId}`, 'GET', foreign.apiKey), {
        params: Promise.resolve({ id: watchId }),
      })).status
    ).toBe(404);

    // 4. Enforce 20-source per-account limit -> 409 Conflict.
    for (let i = 1; i < MAX_WATCHED_SOURCES_PER_ACCOUNT; i += 1) {
      await watchedSourceStore.create(owner.user.id, {
        name: `Extra ${i}`,
        enabled: true,
        seedExisting: true,
        source: { credentialId: srcCred, prefix: `in-${i}/` },
        action: { targetFormat: 'json' },
        destination: { credentialId: destCred, prefix: `out-${i}/` },
        pollIntervalSeconds: 300,
      });
    }
    const capRes = await v1WatchesPost(
      jsonRequest('/api/v1/watched-sources', 'POST', owner.apiKey, {
        name: '21st source',
        source: { credentialId: srcCred, prefix: 'overflow/' },
        action: { targetFormat: 'json' },
        destination: { credentialId: destCred, prefix: 'out-overflow/' },
      })
    );
    expect(capRes.status).toBe(409);
    expect((await capRes.json()).code).toBe('watched_source_limit_reached');

    const delRes = await v1WatchDelete(
      jsonRequest(`/api/v1/watched-sources/${watchId}`, 'DELETE', owner.apiKey),
      { params: Promise.resolve({ id: watchId }) }
    );
    expect(delRes.status).toBe(204);
  });

  it('prevents infinite loops when source and destination share credentials unless excludePrefix or includeExtensions isolates outputs', async () => {
    const owner = await createAccount('loop');
    const sameCred = await storeS3Cred(owner.user.id, 'shared-bucket');

    expect(
      hasWatchLoopRisk({
        provider: 's3',
        sourceCredentialId: sameCred,
        sourcePrefix: 'inbox/',
        destinationCredentialId: sameCred,
        destinationPrefix: 'inbox/out/',
        targetFormat: 'json',
      })
    ).toBe(true);

    // Refused via HTTP POST (equal prefix and nested prefix).
    for (const destPrefix of ['inbox/', 'inbox/nested/', '']) {
      const res = await v1WatchesPost(
        jsonRequest('/api/v1/watched-sources', 'POST', owner.apiKey, {
          name: 'Loop risk',
          source: { credentialId: sameCred, prefix: destPrefix === '' ? '' : 'inbox/' },
          action: { targetFormat: 'json' },
          destination: { credentialId: sameCred, prefix: destPrefix },
        })
      );
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe('watched_source_loop_detected');
    }

    // Allowed when excludePrefix strictly covers destination.prefix.
    const withExclude = await v1WatchesPost(
      jsonRequest('/api/v1/watched-sources', 'POST', owner.apiKey, {
        name: 'Safe exclude',
        source: { credentialId: sameCred, prefix: 'inbox/', excludePrefix: 'inbox/out/' },
        action: { targetFormat: 'json' },
        destination: { credentialId: sameCred, prefix: 'inbox/out/' },
      })
    );
    expect(withExclude.status).toBe(201);

    // Allowed when includeExtensions excludes action.targetFormat.
    const withExts = await v1WatchesPost(
      jsonRequest('/api/v1/watched-sources', 'POST', owner.apiKey, {
        name: 'Safe ext isolation',
        source: { credentialId: sameCred, prefix: 'inbox/', includeExtensions: ['csv'] },
        action: { targetFormat: 'json' },
        destination: { credentialId: sameCred, prefix: 'inbox/' },
      })
    );
    expect(withExts.status).toBe(201);

    // Refused if includeExtensions includes action.targetFormat.
    const unsafeExts = await v1WatchesPost(
      jsonRequest('/api/v1/watched-sources', 'POST', owner.apiKey, {
        name: 'Unsafe ext',
        source: { credentialId: sameCred, prefix: 'inbox/', includeExtensions: ['csv', 'json'] },
        action: { targetFormat: 'json' },
        destination: { credentialId: sameCred, prefix: 'inbox/' },
      })
    );
    expect(unsafeExts.status).toBe(400);
    expect((await unsafeExts.json()).code).toBe('watched_source_loop_detected');
  });

  it('seeds existing objects without converting, converts new/resized files, enforces 10 jobs/tick and 200 listing cap, and bounds seen history at 10000', async () => {
    const owner = await createAccount('poll-behavior');
    await redisKeyStore.creditPackage(owner.user.id, {
      transactionId: `poll-credits-${crypto.randomUUID()}`,
      credits: 20,
      paid: '100',
      at: Date.now(),
    });
    const srcCred = await storeS3Cred(owner.user.id, 'src-bucket');
    const destCred = await storeS3Cred(owner.user.id, 'dest-bucket');

    const preset = await presetStore.create(owner.user.id, {
      name: 'CSV Tasks Pipeline',
      kind: 'tasks',
      tasks: {
        step_convert: { operation: 'convert', input: 'import', output_format: 'json' },
      },
    });

    const watchRes = await v1WatchesPost(
      jsonRequest('/api/v1/watched-sources', 'POST', owner.apiKey, {
        name: 'Seeded S3 Watch',
        seedExisting: true,
        source: { credentialId: srcCred, prefix: 'in/', excludePrefix: 'in/skip/', includeExtensions: ['csv'] },
        action: { presetId: preset.id },
        destination: { credentialId: destCred, prefix: 'out/' },
      })
    );
    expect(watchRes.status).toBe(201);
    const watchId = (await watchRes.json()).watchedSource.id as string;

    let remoteFiles: Array<{ key: string; size: number }> = [
      { key: 'in/old-a.csv', size: 120 },
      { key: 'in/old-b.csv', size: 240 },
      { key: 'in/ignored.png', size: 500 },
      { key: 'in/skip/hidden.csv', size: 300 },
    ];
    const listSpy = vi
      .spyOn(S3StorageAdapter.prototype, 'listObjectsXml')
      .mockImplementation(async (_prefix, page) => {
        expect(page.maxKeys).toBe(MAX_FILES_PER_WATCH_LISTING + 1);
        return buildS3ListXml(remoteFiles, false);
      });

    // Tick 1: seedExisting: true seeds initial matching entries without submitting jobs.
    const seedPoll = await v1WatchPoll(
      jsonRequest(`/api/v1/watched-sources/${watchId}/poll`, 'POST', owner.apiKey),
      { params: Promise.resolve({ id: watchId }) }
    );
    expect(seedPoll.status).toBe(200);
    const seedBody = await seedPoll.json();
    expect(seedBody).toEqual({
      success: true,
      polled: true,
      seeded: true,
      discovered: 2,
      triggeredJobIds: [],
      skipped: 2,
    });
    expect(listSpy).toHaveBeenCalledTimes(1);

    // Tick 2: same files -> 0 triggered, 2 skipped, seeded: false.
    const secondPoll = await (
      await v1WatchPoll(jsonRequest(`/api/v1/watched-sources/${watchId}/poll`, 'POST', owner.apiKey), {
        params: Promise.resolve({ id: watchId }),
      })
    ).json();
    expect(secondPoll).toEqual({
      success: true,
      polled: true,
      seeded: false,
      discovered: 2,
      triggeredJobIds: [],
      skipped: 2,
    });

    // Tick 3: 1 new file + 1 resized existing file -> triggers 2 sealed graphs cleanly.
    remoteFiles = [
      { key: 'in/old-a.csv', size: 125 }, // resized!
      { key: 'in/old-b.csv', size: 240 },
      { key: 'in/new-c.csv', size: 410 },
    ];
    const thirdPoll = await (
      await v1WatchPoll(jsonRequest(`/api/v1/watched-sources/${watchId}/poll`, 'POST', owner.apiKey), {
        params: Promise.resolve({ id: watchId }),
      })
    ).json();
    expect(thirdPoll.seeded).toBe(false);
    expect(thirdPoll.discovered).toBe(3);
    expect(thirdPoll.skipped).toBe(1);
    expect(thirdPoll.triggeredJobIds).toHaveLength(2);

    const graphState = await graphScheduler.getGraphState(thirdPoll.triggeredJobIds[0]!);
    expect(graphState?.graph.nodes.import).toMatchObject({ op: 'import.s3', key: 'in/new-c.csv' });
    expect(graphState?.graph.nodes.export).toMatchObject({ op: 'export.s3', prefix: 'out/' });

    // Direct 12-file tick test with seedExisting: false verifies MAX_JOBS_PER_WATCH_TICK = 10 cap.
    const batchWatch = await watchedSourceStore.create(owner.user.id, {
      name: 'Backlog Watch',
      enabled: true,
      seedExisting: false,
      source: { credentialId: srcCred, prefix: 'backlog/' },
      action: { targetFormat: 'json' },
      destination: { credentialId: destCred, prefix: 'out/' },
      pollIntervalSeconds: 300,
    });
    const twelveFiles = Array.from({ length: 12 }, (_, idx) => ({
      key: `backlog/item-${String(idx).padStart(2, '0')}.csv`,
      size: 100 + idx,
    }));
    const poll1 = await pollWatchedSource(batchWatch.id, owner.user.id, {
      listFiles: async () => ({ provider: 's3', entries: twelveFiles }),
    });
    expect(poll1?.triggeredJobIds).toHaveLength(MAX_JOBS_PER_WATCH_TICK);
    const poll2 = await pollWatchedSource(batchWatch.id, owner.user.id, {
      listFiles: async () => ({ provider: 's3', entries: twelveFiles }),
    });
    expect(poll2?.triggeredJobIds).toHaveLength(2);
    expect(poll2?.skipped).toBe(MAX_JOBS_PER_WATCH_TICK);

    // Bounded seen map evicts oldest keys deterministically above MAX_SEEN_KEYS_PER_WATCH (10,000).
    const overflowEntries = Array.from({ length: MAX_SEEN_KEYS_PER_WATCH + 5 }, (_, idx) => ({
      key: `seen/k-${String(idx).padStart(5, '0')}.csv`,
      size: 10,
    }));
    const finalCount = await watchedSourceStore.markFilesSeen(batchWatch.id, owner.user.id, overflowEntries);
    expect(finalCount).toBe(MAX_SEEN_KEYS_PER_WATCH);
    const seenAfter = await watchedSourceStore.listSeen(batchWatch.id, owner.user.id);
    expect(seenAfter.size).toBe(MAX_SEEN_KEYS_PER_WATCH);
    expect(seenAfter.has('seen/k-00000.csv')).toBe(false);
    expect(seenAfter.has('seen/k-00004.csv')).toBe(false);
    expect(seenAfter.has(`seen/k-${String(MAX_SEEN_KEYS_PER_WATCH + 4).padStart(5, '0')}.csv`)).toBe(true);

    // Verify listWatchedSourceFiles enforces sorting, filtering, and the 200-file cap.
    const listedResult = await listWatchedSourceFiles(
      { credentialId: srcCred, prefix: 'in/', includeExtensions: ['csv'] },
      owner.user.id
    );
    expect(listedResult.entries.map((e) => e.key)).toEqual(['in/new-c.csv', 'in/old-a.csv', 'in/old-b.csv']);

    const tooManyXml = buildS3ListXml(
      Array.from({ length: MAX_FILES_PER_WATCH_LISTING + 1 }, (_, i) => ({
        key: `in/f-${i}.csv`,
        size: 10,
      })),
      true
    );
    listSpy.mockResolvedValueOnce(tooManyXml);
    await expect(
      listWatchedSourceFiles({ credentialId: srcCred, prefix: 'in/' }, owner.user.id)
    ).rejects.toThrow(/200/);
  });

  it('enforces real account conversion quota, stops without marking unseen files when exhausted, auto-pauses at 10 failures, and supports leader-locked worker ticks', async () => {
    const owner = await createAccount('quota-free', 'free');
    const srcCred = await storeS3Cred(owner.user.id, 'quota-src');
    const destCred = await storeS3Cred(owner.user.id, 'quota-dest');

    // Leave caller with exactly 1 credit remaining via real reserve + commit.
    for (let i = 0; i < FREE_DAILY_CREDITS - 1; i += 1) {
      const reserved = await redisKeyStore.reserveQuota(owner.user.id, 1);
      expect(reserved.allowed).toBe(true);
      await redisKeyStore.commitQuota(reserved.reservationId!);
    }
    expect((await redisKeyStore.getQuotaUsage(owner.user.id)).remaining).toBe(1);

    const watch = await watchedSourceStore.create(owner.user.id, {
      name: 'Quota Watch',
      enabled: true,
      seedExisting: false,
      source: { credentialId: srcCred, prefix: 'q/' },
      action: { targetFormat: 'json' },
      destination: { credentialId: destCred, prefix: 'q-out/' },
      pollIntervalSeconds: 60,
    });

    const threeFiles = [
      { key: 'q/01.csv', size: 10 },
      { key: 'q/02.csv', size: 10 },
      { key: 'q/03.csv', size: 10 },
    ];
    const firstTick = await pollWatchedSource(watch.id, owner.user.id, {
      listFiles: async () => ({ provider: 's3', entries: threeFiles }),
    });
    expect(firstTick?.triggeredJobIds).toHaveLength(1);
    expect(firstTick?.lastError).toBe('Quota exhausted');
    expect((await redisKeyStore.getQuotaUsage(owner.user.id)).remaining).toBe(0);

    // Only file #1 was marked seen; #2 and #3 stay unseen so topping up promo credits processes them.
    const seenAfterExhaust = await watchedSourceStore.listSeen(watch.id, owner.user.id);
    expect([...seenAfterExhaust.keys()]).toEqual(['q/01.csv']);

    await redisKeyStore.creditPackage(owner.user.id, {
      transactionId: `promo-${crypto.randomUUID()}`,
      credits: 5,
      paid: '50',
      at: Date.now(),
    });
    const resumedTick = await pollWatchedSource(watch.id, owner.user.id, {
      listFiles: async () => ({ provider: 's3', entries: threeFiles }),
    });
    expect(resumedTick?.triggeredJobIds).toHaveLength(2);
    expect(resumedTick?.skipped).toBe(1);
    expect(resumedTick?.lastError).toBeUndefined();

    // Auto-pause at MAX_CONSECUTIVE_FAILURES = 10 and sanitize server paths in lastError.
    for (let attempt = 1; attempt <= MAX_CONSECUTIVE_FAILURES; attempt += 1) {
      const failRes = await pollWatchedSource(watch.id, owner.user.id, {
        listFiles: async () => {
          throw new Error(`ECONNREFUSED reading /opt/easyconvert/secrets/${attempt}`);
        },
      });
      expect(failRes?.lastError?.includes('/opt/easyconvert')).toBe(false);
    }
    const paused = await watchedSourceStore.get(watch.id, owner.user.id);
    expect(paused?.enabled).toBe(false);
    expect(paused?.consecutiveFailures).toBe(MAX_CONSECUTIVE_FAILURES);

    // Paused watch is skipped during worker ticks; PATCH enabled:true resets consecutiveFailures to 0.
    const pausedTickReport = await runWatchedSourcesPollTick({ now: () => Date.now() + 3_600_000 });
    expect(pausedTickReport.polledSources).toBe(0);

    const reEnabledRes = await v1WatchPatch(
      jsonRequest(`/api/v1/watched-sources/${watch.id}`, 'PATCH', owner.apiKey, { enabled: true }),
      { params: Promise.resolve({ id: watch.id }) }
    );
    expect(reEnabledRes.status).toBe(200);
    const reEnabledBody = await reEnabledRes.json();
    expect(reEnabledBody.watchedSource.enabled).toBe(true);
    expect(reEnabledBody.watchedSource.consecutiveFailures).toBe(0);
    expect(reEnabledBody.watchedSource.lastError).toBeUndefined();

    // Worker tick runs up to 25 due sources under leader lock.
    const baseNow = Date.now() + 7_200_000;
    for (let i = 0; i < MAX_WATCHED_SOURCES_PER_WORKER_TICK + 4; i += 1) {
      const extraUser = await createAccount(`worker-${i}`);
      const c1 = await storeS3Cred(extraUser.user.id, `w-src-${i}`);
      const c2 = await storeS3Cred(extraUser.user.id, `w-dst-${i}`);
      await watchedSourceStore.create(extraUser.user.id, {
        name: `Worker watch ${i}`,
        enabled: true,
        seedExisting: true,
        source: { credentialId: c1, prefix: 'in/' },
        action: { targetFormat: 'json' },
        destination: { credentialId: c2, prefix: 'out/' },
        pollIntervalSeconds: 60,
      });
    }
    // Immediately calling another tick skips due to leader hold; releasing local lock runs the next tick cleanly.
    const heldTickReport = await runWatchedSourcesPollTick({
      now: () => baseNow + 3_600_000,
      listFiles: async () => ({ provider: 's3', entries: [] }),
    });
    expect(heldTickReport.polledSources).toBe(0);

    resetLocalSweepLocksForTests();
    const tickReport = await runWatchedSourcesPollTick({
      now: () => baseNow + 3_600_000,
      listFiles: async () => ({ provider: 's3', entries: [] }),
    });
    expect(tickReport.polledSources).toBe(MAX_WATCHED_SOURCES_PER_WORKER_TICK);

    // Config settings & OpenAPI contract checks.
    vi.stubEnv('WATCHED_SOURCES_POLL_ENABLED', 'false');
    vi.stubEnv('WATCHED_SOURCES_POLL_TICK_MS', '15000');
    expect(readWatchedSourcesPollSettings()).toEqual({ enabled: false, tickMs: 15_000 });
    startWatchedSourcesPoller();
    stopWatchedSourcesPoller();

    const spec = await (await getOpenApi()).json();
    expect(spec.paths['/api/v1/watched-sources'].post.operationId).toBe('createWatchedSourceV1');
    expect(spec.paths['/api/v1/watched-sources/{id}/poll'].post.operationId).toBe('pollWatchedSourceV1');

    // Account erasure removes user's watched sources cleanly.
    const plan = await planAccountErasure(owner.user.id);
    expect(plan?.watchedSourceIds).toEqual([watch.id]);
    const eraseOutcome = await eraseAccount(plan!, { drainMs: 0 });
    expect(eraseOutcome.runningJobIds).toEqual([]);
    expect(await watchedSourceStore.list(owner.user.id)).toEqual([]);
    expect(await watchedSourceStore.listIdsByUser(owner.user.id)).toEqual([]);
  });

  // skip-ok: mode selection. Executes live Redis Lua/ZSET scripts when REDIS_URL is set.
  it.skipIf(!process.env.REDIS_URL)(
    'executes Lua creation limits, 10000-entry seen eviction, ZRANGEBYSCORE polling, and Redis account erasure',
    async () => {
      const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: 1 });
      redisKeyStore.setRedisClient(redis);
      userStore.setRedisClient(redis);
      presetStore.setRedisClient(redis);
      watchedSourceStore.setRedisClient(redis);
      try {
        const { user } = await createAccount('redis-lua');
        const p = await presetStore.create(user.id, {
          name: 'Redis Preset',
          kind: 'convert',
          targetFormat: 'json',
        });
        expect((await presetStore.get(p.id, user.id))?.name).toBe('Redis Preset');

        const credA = await credentialsVault.store(user.id, {
          type: 's3',
          bucket: 'redis-src',
          accessKeyId: 'AKIAREDIS123456',
          secretAccessKey: 'redis-secret-value',
          region: 'us-east-1',
        });
        const credB = await credentialsVault.store(user.id, {
          type: 's3',
          bucket: 'redis-dst',
          accessKeyId: 'AKIAREDIS123456',
          secretAccessKey: 'redis-secret-value',
          region: 'us-east-1',
        });

        const ws = await watchedSourceStore.create(user.id, {
          name: 'Redis Watch',
          enabled: true,
          seedExisting: true,
          source: { credentialId: credA, prefix: 'in/' },
          action: { presetId: p.id },
          destination: { credentialId: credB, prefix: 'out/' },
          pollIntervalSeconds: 60,
        });

        const many = Array.from({ length: MAX_SEEN_KEYS_PER_WATCH + 3 }, (_, idx) => ({
          key: `in/f-${String(idx).padStart(5, '0')}.csv`,
          size: 42,
        }));
        const countAfter = await watchedSourceStore.markFilesSeen(ws.id, user.id, many);
        expect(countAfter).toBe(MAX_SEEN_KEYS_PER_WATCH);
        const seen = await watchedSourceStore.listSeen(ws.id, user.id);
        expect(seen.has('in/f-00000.csv')).toBe(false);
        expect(seen.has('in/f-00002.csv')).toBe(false);
        expect(seen.has(`in/f-${String(MAX_SEEN_KEYS_PER_WATCH + 2).padStart(5, '0')}.csv`)).toBe(true);

        const due = await watchedSourceStore.listDueActiveSources(Date.now() + 1000, 10);
        expect(due.some((entry) => entry.id === ws.id)).toBe(true);

        const plan = await planAccountErasure(user.id);
        expect(plan?.presetIds).toEqual([p.id]);
        expect(plan?.watchedSourceIds).toEqual([ws.id]);
        await eraseAccount(plan!, { drainMs: 0 });
        expect(await presetStore.list(user.id)).toEqual([]);
        expect(await watchedSourceStore.list(user.id)).toEqual([]);
        const dueAfter = await watchedSourceStore.listDueActiveSources(Date.now() + 1000, 100);
        expect(dueAfter.some((entry) => entry.id === ws.id)).toBe(false);
      } finally {
        await redis.quit().catch(() => undefined);
      }
    }
  );
});
