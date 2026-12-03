import os from 'node:os';
import { redisKeyStore } from '../api-keys/redis-key-store';
import { ENGINE_IDS, ENGINE_NAMES, isEngineId, type EngineId } from '../conversions/engine-ids';
import { QueueUnavailableError } from '../types';

/**
 * Live queue-worker presence registry and Web execution mode helper.
 *
 * Workers refresh their presence in a Redis sorted set (`<prefix>workers:live`, score = epoch ms) on every
 * heartbeat tick, publish their installed native engine inventory to `<prefix>workers:engines` so stateless
 * `webslim` replicas answer `GET /api/formats` accurately, and remove themselves when draining.
 */

export type WebExecutionMode = 'hybrid' | 'queue-only';

export interface WorkerEngineEntry {
  id: EngineId;
  name: string;
  installed: boolean;
  version?: string;
}

interface StoredWorkerEngines {
  updatedAt: number;
  engines: ReadonlyArray<{ id: EngineId; installed: boolean; version?: string }>;
}

const DEFAULT_WORKER_STALE_MS = 35_000;
const MAX_ENGINE_SNAPSHOT_BYTES = 16_384;
const MAX_ENGINE_WORKERS = 64;
const MAX_ENGINE_HASH_SCAN = 256;
const PRUNE_ENGINE_HASH_THRESHOLD = 32;
const MAX_ENGINE_VERSION_LENGTH = 64;
const VALID_VERSION_PATTERN = /^[\x21-\x7e]{1,64}$/;
const localLiveWorkers = new Set<string>();
const localLiveWorkerEngines = new Map<string, StoredWorkerEngines>();

export const CURRENT_WORKER_INSTANCE_ID = `${os.hostname()}:${process.pid}`;

export function resolveWebExecutionMode(
  env: Readonly<Record<string, string | undefined>> = process.env
): WebExecutionMode {
  return env.WEB_EXECUTION_MODE?.trim() === 'queue-only' ? 'queue-only' : 'hybrid';
}

export function isQueueOnlyWebMode(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  return resolveWebExecutionMode(env) === 'queue-only';
}

function workerStaleWindowMs(): number {
  const parsed = Number(process.env.WORKER_HEARTBEAT_MAX_STALE_MS);
  return Number.isInteger(parsed) && parsed >= 5_000 ? parsed : DEFAULT_WORKER_STALE_MS;
}

function liveWorkersKey(): string {
  return `${redisKeyStore.getPrefix()}workers:live`;
}

function liveWorkerEnginesKey(): string {
  return `${redisKeyStore.getPrefix()}workers:engines`;
}

function sanitizeEngineVersion(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_ENGINE_VERSION_LENGTH) return undefined;
  return VALID_VERSION_PATTERN.test(trimmed) ? trimmed : undefined;
}

function parseStoredWorkerEngines(raw: string, minUpdatedAt: number): StoredWorkerEngines | null {
  if (raw.length === 0 || raw.length > MAX_ENGINE_SNAPSHOT_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as { updatedAt?: unknown; engines?: unknown };
  if (typeof record.updatedAt !== 'number' || !Number.isFinite(record.updatedAt) || record.updatedAt < minUpdatedAt) {
    return null;
  }
  if (!Array.isArray(record.engines) || record.engines.length > ENGINE_IDS.length) return null;
  const engines: Array<{ id: EngineId; installed: boolean; version?: string }> = [];
  for (const item of record.engines) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as { id?: unknown; installed?: unknown; version?: unknown };
    if (!isEngineId(entry.id) || typeof entry.installed !== 'boolean') continue;
    const version = sanitizeEngineVersion(entry.version);
    engines.push({ id: entry.id, installed: entry.installed, ...(version === undefined ? {} : { version }) });
  }
  return engines.length > 0 ? { updatedAt: record.updatedAt, engines } : null;
}

async function pruneStaleEngineFields(
  redis: { hdel?: (...args: string[]) => Promise<unknown> },
  key: string,
  staleIds: readonly string[]
): Promise<void> {
  if (staleIds.length === 0 || typeof redis.hdel !== 'function') return;
  try {
    await redis.hdel(key, ...staleIds);
  } catch {
    // Best-effort cleanup of expired worker engine entries.
  }
}

export async function publishLiveWorkerEngines(
  engines: ReadonlyArray<{ id: EngineId; installed: boolean; version?: string }>,
  workerId: string = CURRENT_WORKER_INSTANCE_ID,
  now: number = Date.now()
): Promise<void> {
  const staleMs = workerStaleWindowMs();
  const minUpdatedAt = now - staleMs;
  const sanitized = engines
    .filter((entry) => isEngineId(entry.id))
    .map((entry) => {
      const version = sanitizeEngineVersion(entry.version);
      return { id: entry.id, installed: Boolean(entry.installed), ...(version === undefined ? {} : { version }) };
    });
  const snapshot: StoredWorkerEngines = { updatedAt: now, engines: sanitized };
  for (const [id, entry] of localLiveWorkerEngines.entries()) {
    if (entry.updatedAt < minUpdatedAt) localLiveWorkerEngines.delete(id);
  }
  localLiveWorkerEngines.set(workerId, snapshot);

  const redis = redisKeyStore.getRedisClient();
  if (!redis || typeof (redis as { hset?: unknown }).hset !== 'function') return;
  const key = liveWorkerEnginesKey();
  try {
    await redis.hset(key, workerId, JSON.stringify(snapshot));
    if (typeof (redis as { pexpire?: unknown }).pexpire === 'function') {
      await redis.pexpire(key, staleMs * 2);
    }
    if (
      typeof (redis as { hlen?: unknown }).hlen === 'function' &&
      typeof (redis as { hgetall?: unknown }).hgetall === 'function'
    ) {
      const count = await (redis as { hlen: (k: string) => Promise<number> }).hlen(key);
      if (Number(count) > PRUNE_ENGINE_HASH_THRESHOLD) {
        const rawMap = await redis.hgetall(key);
        const staleIds = Object.keys(rawMap ?? {})
          .slice(0, MAX_ENGINE_HASH_SCAN)
          .filter((id) => parseStoredWorkerEngines(rawMap[id], minUpdatedAt) === null);
        await pruneStaleEngineFields(redis, key, staleIds);
      }
    }
  } catch {
    // Non-fatal during transient Redis reconnect.
  }
}

export async function getLiveWorkerEngines(now: number = Date.now()): Promise<Map<EngineId, WorkerEngineEntry> | null> {
  const minUpdatedAt = now - workerStaleWindowMs();
  const snapshots: Array<[workerId: string, snapshot: StoredWorkerEngines]> = [];
  const redis = redisKeyStore.getRedisClient();

  if (redis && typeof (redis as { hgetall?: unknown }).hgetall === 'function') {
    const key = liveWorkerEnginesKey();
    try {
      const rawMap = await redis.hgetall(key);
      const staleIds: string[] = [];
      for (const workerId of Object.keys(rawMap ?? {}).sort((a, b) => a.localeCompare(b)).slice(0, MAX_ENGINE_HASH_SCAN)) {
        const parsed = parseStoredWorkerEngines(rawMap[workerId], minUpdatedAt);
        if (parsed === null) {
          staleIds.push(workerId);
        } else if (snapshots.length < MAX_ENGINE_WORKERS) {
          snapshots.push([workerId, parsed]);
        }
      }
      await pruneStaleEngineFields(redis, key, staleIds);
    } catch {
      // Fall through to local cache if Redis read fails transiently.
    }
  }

  if (snapshots.length === 0) {
    for (const [workerId, snapshot] of [...localLiveWorkerEngines.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (snapshot.updatedAt >= minUpdatedAt) snapshots.push([workerId, snapshot]);
    }
  }

  if (snapshots.length === 0) return null;

  const merged = new Map<EngineId, WorkerEngineEntry>();
  for (const id of ENGINE_IDS) {
    merged.set(id, { id, name: ENGINE_NAMES[id], installed: false });
  }
  for (const [, snapshot] of snapshots) {
    for (const entry of snapshot.engines) {
      const current = merged.get(entry.id);
      if (!current) continue;
      if (entry.installed) {
        current.installed = true;
        if (current.version === undefined && entry.version !== undefined) {
          current.version = entry.version;
        }
      }
    }
  }
  return merged;
}

export async function registerLiveWorkerHeartbeat(
  workerId: string = CURRENT_WORKER_INSTANCE_ID,
  now: number = Date.now()
): Promise<void> {
  localLiveWorkers.add(workerId);
  const redis = redisKeyStore.getRedisClient();
  if (!redis || typeof (redis as { zadd?: unknown }).zadd !== 'function') return;
  const staleMs = workerStaleWindowMs();
  const key = liveWorkersKey();
  try {
    await redis.zadd(key, String(now), workerId);
    if (typeof (redis as { zremrangebyscore?: unknown }).zremrangebyscore === 'function') {
      await redis.zremrangebyscore(key, '-inf', String(now - staleMs));
    }
    if (typeof (redis as { pexpire?: unknown }).pexpire === 'function') {
      await redis.pexpire(key, staleMs * 2);
    }
  } catch {
    // Non-fatal during transient Redis reconnect; local worker set still tracks in-process state.
  }
}

export async function unregisterLiveWorkerHeartbeat(
  workerId: string = CURRENT_WORKER_INSTANCE_ID
): Promise<void> {
  localLiveWorkers.delete(workerId);
  localLiveWorkerEngines.delete(workerId);
  const redis = redisKeyStore.getRedisClient();
  if (!redis) return;
  try {
    if (typeof (redis as { zrem?: unknown }).zrem === 'function') {
      await redis.zrem(liveWorkersKey(), workerId);
    }
    if (typeof (redis as { hdel?: unknown }).hdel === 'function') {
      await redis.hdel(liveWorkerEnginesKey(), workerId);
    }
  } catch {
    // Best-effort cleanup on shutdown.
  }
}

export async function hasLiveQueueWorker(now: number = Date.now()): Promise<boolean> {
  if (localLiveWorkers.size > 0 || process.env.EASYCONVERT_WORKER_ENABLED === 'true') {
    return true;
  }
  const redis = redisKeyStore.getRedisClient();
  if (!redis || typeof (redis as { zcount?: unknown }).zcount !== 'function') {
    return false;
  }
  const minScore = now - workerStaleWindowMs();
  try {
    const count = await redis.zcount(liveWorkersKey(), String(minScore), '+inf');
    return Number(count) > 0;
  } catch (error: unknown) {
    throw new QueueUnavailableError(
      'worker-presence',
      error instanceof Error ? error.message : 'Redis worker presence check failed'
    );
  }
}

export function resetLocalLiveWorkersForTests(): void {
  localLiveWorkers.clear();
  localLiveWorkerEngines.clear();
}
