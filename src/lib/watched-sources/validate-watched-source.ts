import type { UserTier } from '../auth/types';
import { ConversionOptionsSchema, validateOrProblem } from '../api/contracts';
import { MAX_WEBHOOK_URL_LENGTH } from '../api/field-limits';
import { findForbiddenSecretPath, presetStore, PRESET_ID_PATTERN, type PresetRecord } from '../presets';
import { getFormatByExtension } from '../registry';
import { assertPublicOutboundUrl, OutboundRequestBlockedError } from '../security/safe-fetch';
import { UNAVAILABLE_STORAGE_PROVIDERS } from '../storage/adapters';
import { credentialsVault, CredentialsVaultPersistenceError } from '../storage/credentials-vault';
import { remotePathProblem } from '../storage/customer-storage-paths';
import type { ConversionOptions } from '../types';
import {
  DEFAULT_POLL_INTERVAL_SECONDS,
  LISTABLE_STORAGE_PROVIDERS,
  MAX_INCLUDE_EXTENSIONS,
  MAX_POLL_INTERVAL_SECONDS,
  MAX_WATCH_NAME_LENGTH,
  MAX_WATCH_PREFIX_LENGTH,
  MIN_POLL_INTERVAL_SECONDS,
  type ListableStorageProvider,
  type WatchedSourceAction,
  type WatchedSourceCreateInput,
  type WatchedSourceDestinationConfig,
  type WatchedSourceRecord,
  type WatchedSourceSourceConfig,
} from './types';

const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const EXTENSION_TOKEN_PATTERN = /^[a-z0-9]{1,16}$/;
const CREDENTIAL_ID_PATTERN = /^cred_[a-f0-9]{32}$/;
const CREATE_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'name',
  'enabled',
  'seedExisting',
  'source',
  'action',
  'destination',
  'pollIntervalSeconds',
  'webhookUrl',
]);

export type WatchedSourceValidationResult =
  | { ok: true; data: WatchedSourceCreateInput }
  | { ok: false; status: number; title?: string; detail: string; code?: string };

export type WatchedSourceValidationFailure = Extract<WatchedSourceValidationResult, { ok: false }>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeKeyPrefix(prefix: string): string {
  return prefix.replace(/^\/+/, '');
}

function normalizeDirPath(prefix: string): string {
  return prefix.replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
}

function prefixContains(provider: ListableStorageProvider, parentPrefix: string, candidatePrefix: string): boolean {
  if (provider === 'sftp' || provider === 'webdav') {
    const parent = normalizeDirPath(parentPrefix);
    const candidate = normalizeDirPath(candidatePrefix);
    if (parent === '') return true;
    return candidate === parent || candidate.startsWith(`${parent}/`);
  }
  const parent = normalizeKeyPrefix(parentPrefix);
  const candidate = normalizeKeyPrefix(candidatePrefix);
  if (parent === '') return true;
  return candidate === parent || candidate.startsWith(parent);
}

function normalizedComparable(provider: ListableStorageProvider, prefix: string): string {
  return provider === 'sftp' || provider === 'webdav' ? normalizeDirPath(prefix) : normalizeKeyPrefix(prefix);
}

/** Checks whether a watched source can feed its own converted output back into its input listing. */
export function hasWatchLoopRisk(params: {
  provider: ListableStorageProvider;
  sourceCredentialId: string;
  sourcePrefix: string;
  excludePrefix?: string;
  includeExtensions?: readonly string[];
  destinationCredentialId: string;
  destinationPrefix: string;
  targetFormat?: string;
}): boolean {
  if (params.destinationCredentialId !== params.sourceCredentialId) return false;
  if (!prefixContains(params.provider, params.sourcePrefix, params.destinationPrefix)) return false;

  if (
    params.excludePrefix &&
    prefixContains(params.provider, params.excludePrefix, params.destinationPrefix) &&
    normalizedComparable(params.provider, params.excludePrefix) !== normalizedComparable(params.provider, params.sourcePrefix)
  ) {
    return false;
  }

  if (
    params.targetFormat &&
    params.includeExtensions &&
    params.includeExtensions.length > 0 &&
    !params.includeExtensions.includes(params.targetFormat)
  ) {
    return false;
  }

  return true;
}

/** Extracts single known final target format from a preset (`convert` or compatible `tasks`). */
export function resolvePresetEffectiveTargetFormat(preset: PresetRecord): string | undefined {
  if (preset.kind === 'convert') return preset.targetFormat;
  if (preset.targetFormat) return preset.targetFormat;
  if (!preset.tasks) return undefined;
  const tasks = Object.values(preset.tasks);
  for (let i = tasks.length - 1; i >= 0; i -= 1) {
    const t = tasks[i]!;
    if ((t.operation === 'convert' || t.operation === 'merge' || t.operation === 'archive/create') && t.output_format) {
      return getFormatByExtension(t.output_format.toLowerCase())?.id;
    }
  }
  return undefined;
}

/** Ensures a `tasks` preset has no external import/capture step overriding the watched-source input. */
export function isPresetCompatibleWithWatch(preset: PresetRecord): boolean {
  if (preset.kind === 'convert') return Boolean(preset.targetFormat);
  if (!preset.tasks || Object.keys(preset.tasks).length === 0) return false;
  for (const task of Object.values(preset.tasks)) {
    const op = task.operation;
    if (
      op === 'capture/website' ||
      op === 'import/url' ||
      op === 'import/s3' ||
      op === 'import/gcs' ||
      op === 'import/azure-blob' ||
      op === 'import/sftp' ||
      op === 'import/webdav'
    ) {
      return false;
    }
  }
  return true;
}

function validatePrefixValue(raw: unknown, fieldName: string): { ok: true; value: string } | WatchedSourceValidationFailure {
  if (typeof raw !== 'string') {
    return { ok: false, status: 400, detail: `Invalid "${fieldName}": expected a string.` };
  }
  const trimmed = raw.trim();
  if (trimmed.length > MAX_WATCH_PREFIX_LENGTH) {
    return { ok: false, status: 400, detail: `Invalid "${fieldName}": must be at most ${MAX_WATCH_PREFIX_LENGTH} characters.` };
  }
  const problem = remotePathProblem(trimmed, { allowEmpty: true });
  if (problem) {
    return { ok: false, status: 400, detail: `Invalid "${fieldName}" ${problem}.` };
  }
  return { ok: true, value: trimmed };
}

function validateIncludeExtensions(raw: unknown): { ok: true; value: string[] | undefined } | WatchedSourceValidationFailure {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (!Array.isArray(raw)) {
    return { ok: false, status: 400, detail: 'Invalid "source.includeExtensions": expected an array of extensions.' };
  }
  if (raw.length > MAX_INCLUDE_EXTENSIONS) {
    return { ok: false, status: 400, detail: `Invalid "source.includeExtensions": at most ${MAX_INCLUDE_EXTENSIONS} entries allowed.` };
  }
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || !EXTENSION_TOKEN_PATTERN.test(item)) {
      return {
        ok: false,
        status: 400,
        detail: 'Invalid "source.includeExtensions": each item must be a lowercase alphanumeric extension without a leading dot.',
      };
    }
    if (!seen.has(item)) {
      seen.add(item);
      deduped.push(item);
    }
  }
  return { ok: true, value: deduped.length > 0 ? deduped : undefined };
}

async function resolveValidatedCredential(
  credentialId: unknown,
  userId: string,
  role: 'source' | 'destination'
): Promise<{ ok: true; id: string; type: ListableStorageProvider } | WatchedSourceValidationFailure> {
  if (typeof credentialId !== 'string' || !CREDENTIAL_ID_PATTERN.test(credentialId)) {
    return {
      ok: false,
      status: 400,
      code: 'storage_credential_not_found',
      detail: `Invalid "${role}.credentialId": expected a saved credential reference ("cred_...").`,
    };
  }
  let cred;
  try {
    cred = await credentialsVault.get(credentialId, userId);
  } catch (err) {
    if (err instanceof CredentialsVaultPersistenceError) {
      return { ok: false, status: 503, title: 'Service Unavailable', detail: err.message };
    }
    throw err;
  }
  if (!cred) {
    return {
      ok: false,
      status: 400,
      code: 'storage_credential_not_found',
      detail: `Credential "${credentialId}" for "${role}" was not found or has expired.`,
    };
  }
  if (UNAVAILABLE_STORAGE_PROVIDERS.has(cred.type)) {
    return {
      ok: false,
      status: 400,
      code: 'byos_provider_unavailable',
      detail: `Storage provider "${cred.type}" is currently unavailable.`,
    };
  }
  if (!LISTABLE_STORAGE_PROVIDERS.has(cred.type)) {
    return {
      ok: false,
      status: 400,
      code: 'unsupported_storage_provider',
      detail: `Storage provider "${cred.type}" cannot be used as a watched source ${role}.`,
    };
  }
  return { ok: true, id: credentialId, type: cred.type as ListableStorageProvider };
}

async function validateSourceConfig(
  rawSource: unknown,
  userId: string
): Promise<{ ok: true; value: WatchedSourceSourceConfig; provider: ListableStorageProvider } | WatchedSourceValidationFailure> {
  if (!isPlainRecord(rawSource)) {
    return { ok: false, status: 400, detail: 'Missing or invalid "source" object.' };
  }
  const cred = await resolveValidatedCredential(rawSource.credentialId, userId, 'source');
  if (!cred.ok) return cred;

  const prefixRes = validatePrefixValue(rawSource.prefix ?? '', 'source.prefix');
  if (!prefixRes.ok) return prefixRes;

  let excludePrefix: string | undefined;
  if (rawSource.excludePrefix !== undefined && rawSource.excludePrefix !== null) {
    const excludeRes = validatePrefixValue(rawSource.excludePrefix, 'source.excludePrefix');
    if (!excludeRes.ok) return excludeRes;
    if (excludeRes.value.length > 0) excludePrefix = excludeRes.value;
  }

  const extRes = validateIncludeExtensions(rawSource.includeExtensions);
  if (!extRes.ok) return extRes;

  return {
    ok: true,
    provider: cred.type,
    value: {
      credentialId: cred.id,
      prefix: prefixRes.value,
      ...(extRes.value ? { includeExtensions: extRes.value } : {}),
      ...(excludePrefix !== undefined ? { excludePrefix } : {}),
    },
  };
}

async function validateDestinationConfig(
  rawDest: unknown,
  userId: string
): Promise<{ ok: true; value: WatchedSourceDestinationConfig; provider: ListableStorageProvider } | WatchedSourceValidationFailure> {
  if (!isPlainRecord(rawDest)) {
    return { ok: false, status: 400, detail: 'Missing or invalid "destination" object.' };
  }
  const cred = await resolveValidatedCredential(rawDest.credentialId, userId, 'destination');
  if (!cred.ok) return cred;

  const prefixRes = validatePrefixValue(rawDest.prefix ?? '', 'destination.prefix');
  if (!prefixRes.ok) return prefixRes;

  return {
    ok: true,
    provider: cred.type,
    value: {
      credentialId: cred.id,
      prefix: prefixRes.value,
    },
  };
}

async function validateActionConfig(
  rawAction: unknown,
  userId: string,
  instanceUri: string
): Promise<{ ok: true; value: WatchedSourceAction; targetFormat?: string } | WatchedSourceValidationFailure> {
  if (!isPlainRecord(rawAction)) {
    return { ok: false, status: 400, detail: 'Missing or invalid "action" object.' };
  }
  const secretPath = findForbiddenSecretPath(rawAction, 'action');
  if (secretPath) {
    return {
      ok: false,
      status: 400,
      code: 'watched_source_secret_forbidden',
      detail: `Watched source actions cannot embed secrets ("${secretPath}"); store credentials in the vault or reference a presetId.`,
    };
  }

  const hasPreset = rawAction.presetId !== undefined;
  const hasTarget = rawAction.targetFormat !== undefined;
  if (hasPreset && (hasTarget || rawAction.options !== undefined)) {
    return {
      ok: false,
      status: 400,
      detail: 'Specify either "action.presetId" OR "action.targetFormat", not both.',
    };
  }
  if (!hasPreset && !hasTarget) {
    return {
      ok: false,
      status: 400,
      detail: 'Watched source "action" must specify "presetId" or "targetFormat".',
    };
  }

  if (hasPreset) {
    if (typeof rawAction.presetId !== 'string' || !PRESET_ID_PATTERN.test(rawAction.presetId)) {
      return { ok: false, status: 400, code: 'preset_not_found', detail: 'Invalid "action.presetId".' };
    }
    const preset = await presetStore.get(rawAction.presetId, userId);
    if (!preset) {
      return { ok: false, status: 400, code: 'preset_not_found', detail: `Preset "${rawAction.presetId}" not found.` };
    }
    if (!isPresetCompatibleWithWatch(preset)) {
      return {
        ok: false,
        status: 400,
        detail: `Preset "${preset.id}" contains non-upload import or capture steps that cannot run from a watched source.`,
      };
    }
    return {
      ok: true,
      value: { presetId: preset.id },
      targetFormat: resolvePresetEffectiveTargetFormat(preset),
    };
  }

  if (typeof rawAction.targetFormat !== 'string' || !rawAction.targetFormat.trim()) {
    return { ok: false, status: 400, detail: 'Invalid "action.targetFormat": expected a non-empty format identifier.' };
  }
  const cleanedTarget = rawAction.targetFormat.trim().toLowerCase().replace(/^\./, '');
  const targetDef = getFormatByExtension(cleanedTarget);
  if (!targetDef) {
    return { ok: false, status: 400, detail: `Unsupported action.targetFormat "${rawAction.targetFormat}".` };
  }

  let validatedOptions: ConversionOptions | undefined;
  if (rawAction.options !== undefined && rawAction.options !== null) {
    if (!isPlainRecord(rawAction.options)) {
      return { ok: false, status: 400, detail: 'Invalid "action.options": expected a JSON object.' };
    }
    const schemaCheck = validateOrProblem(ConversionOptionsSchema, rawAction.options, instanceUri);
    if (!schemaCheck.ok) {
      return { ok: false, status: 400, detail: 'Invalid "action.options" conversion options.' };
    }
    if (Object.keys(rawAction.options).length > 0) {
      validatedOptions = rawAction.options as ConversionOptions;
    }
  }

  return {
    ok: true,
    value: {
      targetFormat: targetDef.id,
      ...(validatedOptions ? { options: validatedOptions } : {}),
    },
    targetFormat: targetDef.id,
  };
}

async function validateOptionalWebhookUrl(rawUrl: unknown): Promise<{ ok: true; value?: string } | WatchedSourceValidationFailure> {
  if (rawUrl === undefined) return { ok: true, value: undefined };
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, status: 400, detail: 'Invalid "webhookUrl": expected a public HTTP(S) URL string.' };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > MAX_WEBHOOK_URL_LENGTH) {
    return { ok: false, status: 400, detail: `Invalid "webhookUrl": at most ${MAX_WEBHOOK_URL_LENGTH} characters allowed.` };
  }
  try {
    await assertPublicOutboundUrl(trimmed);
  } catch (err) {
    const detail = err instanceof OutboundRequestBlockedError ? err.message : 'Invalid or restricted "webhookUrl".';
    return { ok: false, status: 400, code: 'watched_source_webhook_blocked', detail };
  }
  return { ok: true, value: trimmed };
}

function validateScalarFields(record: Record<string, unknown>):
  | { ok: true; name: string; enabled: boolean; seedExisting: boolean; pollIntervalSeconds: number }
  | WatchedSourceValidationFailure {
  if (typeof record.name !== 'string') {
    return { ok: false, status: 400, detail: 'Missing or invalid "name": expected a non-empty string.' };
  }
  const name = record.name.trim();
  if (name.length === 0 || name.length > MAX_WATCH_NAME_LENGTH || CONTROL_CHAR_PATTERN.test(name)) {
    return { ok: false, status: 400, detail: `Invalid "name": must be 1 to ${MAX_WATCH_NAME_LENGTH} printable characters.` };
  }
  const enabled = record.enabled === undefined ? true : record.enabled;
  if (typeof enabled !== 'boolean') {
    return { ok: false, status: 400, detail: 'Invalid "enabled": expected a boolean.' };
  }
  const seedExisting = record.seedExisting === undefined ? true : record.seedExisting;
  if (typeof seedExisting !== 'boolean') {
    return { ok: false, status: 400, detail: 'Invalid "seedExisting": expected a boolean.' };
  }
  const interval = record.pollIntervalSeconds === undefined ? DEFAULT_POLL_INTERVAL_SECONDS : record.pollIntervalSeconds;
  if (
    typeof interval !== 'number' ||
    !Number.isInteger(interval) ||
    interval < MIN_POLL_INTERVAL_SECONDS ||
    interval > MAX_POLL_INTERVAL_SECONDS
  ) {
    return {
      ok: false,
      status: 400,
      detail: `Invalid "pollIntervalSeconds": must be an integer between ${MIN_POLL_INTERVAL_SECONDS} and ${MAX_POLL_INTERVAL_SECONDS}.`,
    };
  }
  return { ok: true, name, enabled, seedExisting, pollIntervalSeconds: interval };
}

/** Validates a watched-source payload including vault ownership, action schema, loop guard, and outbound SSRF guard. */
export async function validateWatchedSourceInput(
  rawBody: unknown,
  options: { userId: string; userTier?: UserTier; instanceUri: string }
): Promise<WatchedSourceValidationResult> {
  if (!isPlainRecord(rawBody)) {
    return { ok: false, status: 400, detail: 'Expected a JSON object request body.' };
  }
  for (const key of Object.keys(rawBody)) {
    if (!CREATE_ALLOWED_KEYS.has(key)) {
      return { ok: false, status: 400, detail: `Unknown watched source field "${key.slice(0, 64)}".` };
    }
  }
  const scalar = validateScalarFields(rawBody);
  if (!scalar.ok) return scalar;

  const webhookRes = await validateOptionalWebhookUrl(rawBody.webhookUrl);
  if (!webhookRes.ok) return webhookRes;

  const sourceRes = await validateSourceConfig(rawBody.source, options.userId);
  if (!sourceRes.ok) return sourceRes;

  const destRes = await validateDestinationConfig(rawBody.destination, options.userId);
  if (!destRes.ok) return destRes;

  const actionRes = await validateActionConfig(rawBody.action, options.userId, options.instanceUri);
  if (!actionRes.ok) return actionRes;

  if (
    hasWatchLoopRisk({
      provider: sourceRes.provider,
      sourceCredentialId: sourceRes.value.credentialId,
      sourcePrefix: sourceRes.value.prefix,
      excludePrefix: sourceRes.value.excludePrefix,
      includeExtensions: sourceRes.value.includeExtensions,
      destinationCredentialId: destRes.value.credentialId,
      destinationPrefix: destRes.value.prefix,
      targetFormat: actionRes.targetFormat,
    })
  ) {
    return {
      ok: false,
      status: 400,
      code: 'watched_source_loop_detected',
      detail:
        'Destination prefix sits inside or equals the watched source prefix on the same credential, which risks an infinite conversion loop. Use another destination credential or prefix, set "source.excludePrefix", or filter "source.includeExtensions" to exclude the target format.',
    };
  }

  return {
    ok: true,
    data: {
      name: scalar.name,
      enabled: scalar.enabled,
      seedExisting: scalar.seedExisting,
      source: sourceRes.value,
      action: actionRes.value,
      destination: destRes.value,
      pollIntervalSeconds: scalar.pollIntervalSeconds,
      ...(webhookRes.value ? { webhookUrl: webhookRes.value } : {}),
    },
  };
}

/** Merges a partial PATCH update onto an existing watched-source record and validates the result. */
export async function validateWatchedSourceUpdateInput(
  existing: WatchedSourceRecord,
  rawBody: unknown,
  options: { userId: string; userTier?: UserTier; instanceUri: string }
): Promise<WatchedSourceValidationResult> {
  if (!isPlainRecord(rawBody)) {
    return { ok: false, status: 400, detail: 'Expected a JSON object request body.' };
  }
  for (const key of Object.keys(rawBody)) {
    if (!CREATE_ALLOWED_KEYS.has(key)) {
      return { ok: false, status: 400, detail: `Unknown watched source field "${key.slice(0, 64)}".` };
    }
  }
  const has = (key: string) => Object.hasOwn(rawBody, key);
  const merged: Record<string, unknown> = {
    name: has('name') ? rawBody.name : existing.name,
    enabled: has('enabled') ? rawBody.enabled : existing.enabled,
    seedExisting: has('seedExisting') ? rawBody.seedExisting : existing.seedExisting,
    source: has('source') ? rawBody.source : existing.source,
    action: has('action') ? rawBody.action : existing.action,
    destination: has('destination') ? rawBody.destination : existing.destination,
    pollIntervalSeconds: has('pollIntervalSeconds') ? rawBody.pollIntervalSeconds : existing.pollIntervalSeconds,
    ...(has('webhookUrl')
      ? rawBody.webhookUrl === null
        ? {}
        : { webhookUrl: rawBody.webhookUrl }
      : existing.webhookUrl !== undefined
        ? { webhookUrl: existing.webhookUrl }
        : {}),
  };
  return validateWatchedSourceInput(merged, options);
}
