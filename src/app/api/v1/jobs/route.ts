import fs from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { admittingNewFiles } from '@/lib/api/storage-full-response';
import { validateApiAccess, authErrorHeaders, creditsUsedUp, reserveConversionUnit, withReservedUnit } from '@/lib/api-keys/guard';
import type { ReservedUnit } from '@/lib/api-keys/hand-off';
import { conversionRefusalResponse } from '@/lib/api/conversion-refusal-response';
import { withRateLimitHeaders } from '@/lib/api/rate-limit';
import type { User } from '@/lib/auth/types';
import { isBillingConfigured } from '@/lib/billing/config';
import type { FormatDefinition } from '@/lib/types';
import { redisKeyStore } from '@/lib/api-keys/redis-key-store';
import { mayUseStorageKeyAsJobInput, STORAGE_OBJECT_NOT_FOUND } from '@/lib/api-keys/owner-access';
import { graphInputKeys, withGraphInputsHeld } from '@/lib/queue/graph/input-cleanup';
import { conversionQueue, getQueueForResourceClass } from '@/lib/queue/conversion-queue';
import { sanitizeNodeOutputFilename } from '@/lib/queue/graph/node-jobs';
import { baseCredits } from '@/lib/billing/credits';
import { handOffConversionJob, trustedInputBytes } from '@/lib/queue/enqueue';
import { stripEngineControls } from '@/lib/conversions/job-time';
import {
  PresetStoreUnavailableError,
  resolveJobPreset,
  type JobPresetExportSpec,
  type JobPresetInputSpec,
} from '@/lib/presets';
import { JobDeadlineError } from '@/lib/queue/job-deadline';
import { concurrencyLimitResponse, mayEnqueue } from '@/lib/queue/concurrency-limit';
import { resolveResourceClass, tierToPriority } from '@/lib/queue/resource-class';
import { generateJobId } from '@/lib/queue/bullmq-engine';
import { storageProvider as s3Storage } from '@/lib/storage';
import { deleteResult } from '@/lib/storage/retention-service';
import { CredentialsVaultPersistenceError } from '@/lib/storage/credentials-vault';
import { storeUploadedBuffer } from '@/lib/api/completed-upload';
import { OBJECT_HEADER_BYTES, readObjectRange } from '@/lib/storage/object-header';
import { getFormatByExtension, unsupportedPairGuidance } from '@/lib/registry';
import { detectUploadedSourceFormat } from '@/lib/uploaded-source-format';
import { ALTO_SNIFF_BYTES, promoteAltoXmlSource } from '@/lib/conversions/ocr-alto-sniff';
import { assertNotSpoofedFile, assertNotSpoofedFilePath, assertNotSpoofedObject, spoofCheckRefusal } from '@/lib/security/file-guard';
import { resolveEffectiveWebhook } from '@/lib/security/ssrf';
import { ConversionOptions, JobStatus, PipelineTask, JobGraph, QueueUnavailableError, typedFailureOf } from '@/lib/types';
import { checkSubmittedEngineChoices } from '@/lib/api/engine-choice-check';
import { assertGraphCaptureAllowed } from '@/lib/capture/capture-enabled';
import { publicJobFailedReason, typedFailureProblem } from '@/lib/api/typed-failure-response';
import {
  validateJobGraph,
  linearTasksToJobGraph,
  linearGraphOutputFormat,
  normalizeGraphNodes,
  JobGraphValidationError,
} from '@/lib/jobs';
import { graphReservationUnits } from '@/lib/jobs/graph-operations';
import { hasRemoteImport, remoteImportPath, storageImportFileName } from '@/lib/jobs/storage-node-validation';
import { missingStorageCredentials } from '@/lib/jobs/storage-credential-check';
import { duplicateKeys } from '@/lib/jobs/duplicate-keys';
import { isNamedTaskMap, namedTaskNameErrors, namedTaskRefusal, namedTasksToJobGraph, type NamedTask, type NamedTaskMap } from '@/lib/jobs/named-tasks';
import { namedJobFields } from '@/lib/jobs/named-task-report';
import { PROBLEM_TYPE_BASE } from '@/lib/refusal-codes';
import { graphScheduler } from '@/lib/queue/graph';
import { sealGraph } from '@/lib/queue/graph/node-jobs';
import { redactForOutput } from '@/lib/security/redact';
import { maskServerText } from '@/lib/security/server-paths';
import { SealingKeyConfigError, SecretSealError } from '@/lib/security/job-secret-seal';
import { checkSubmissionLimits } from '@/lib/jobs/submission-limits';
import { validatePageRangeSyntax } from '@/lib/conversions';
import { canConvertPair, resolveTaskDrivenTargetDef } from '@/lib/conversions/route-formats';
import { createProblemDetailsResponse } from '@/lib/api/problem-details';
import { boundedJsonFieldProblem, parseBoundedJsonField, readBoundedJson } from '@/lib/api/json-body-bounds';
import { INLINE_JOB_PAYLOAD_MAX_BYTES, INLINE_JSON_BODY_MAX_BYTES, fileTooLargeMessage, maxFileBytes, planOfCaller, type Plan, type PlanCaller } from '@/lib/plan-limits';
import { withinSingleRequest } from '@/lib/api/file-size-limit';
import { graphJobState, graphProcessedOn, listVisibleWork } from '@/lib/queue/user-jobs';
import { graphProgress } from '@/lib/queue/graph/graph-progress';
import { describeStorageError } from '@/lib/api/storage-error-response';
import { QUEUE_UNAVAILABLE_DETAIL, queueRetryAfterHeaders, withQueueErrors } from '@/lib/api/queue-error-response';
import {
  validateOrProblem,
  JobCreateRequestSchema,
  ConversionOptionsSchema,
  PipelineTaskSchema,
  NamedTaskMapSchema,
  JobGraphSchema,
} from '@/lib/api/contracts';
import { acquireIdempotency, IdempotencyContext, releaseKey, replyUnderKey } from '@/lib/api/with-idempotency';
import { readMultipartForm, releaseMultipartForm } from '@/lib/api/multipart-body';
import { payloadLimitStatus } from '@/lib/api/payload-limit';
import { deadlineErrorResponse } from '@/lib/api/sync-deadline';
import { refusalCodeOf } from '@/lib/refusal-codes';
import { isInlineInputKey } from '@/lib/storage/key-namespace';
import { tusEngine } from '@/lib/storage/tus-engine';

export const dynamic = 'force-dynamic';

/** The problem of a graph whose nodes only import and export files (`graph-without-conversion`). */
const GRAPH_WITHOUT_CONVERSION_PROBLEM_TYPE = `${PROBLEM_TYPE_BASE}graph-without-conversion`;
const GRAPH_WITHOUT_CONVERSION_DETAIL = 'The graph has no conversion: a job needs at least one node that converts, between its imports and its exports.';

/** The refusal of a job whose stored files the caller may not use, or that a graph reads over the limit of the caller's plan; undefined when every stored file passes. */
type ObjectStatResult = Awaited<ReturnType<typeof s3Storage.stat>>;
type StatFn = (key: string) => ObjectStatResult | Promise<ObjectStatResult>;

function createStatMemo(stat: StatFn = (key) => s3Storage.stat(key)): StatFn {
  const cache = new Map<string, Promise<ObjectStatResult>>();
  return (key: string) => {
    let pending = cache.get(key);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => stat(key))
        .catch((err: unknown) => {
          cache.delete(key);
          throw err;
        });
      cache.set(key, pending);
    }
    return pending;
  };
}

async function storedInputRefusal(
  storageKey: string | undefined,
  graph: JobGraph | undefined,
  caller: PlanCaller & { id: string },
  statKey: StatFn = (key) => s3Storage.stat(key)
): Promise<{ status: number; message: string; title: string } | undefined> {
  const graphKeys = graph ? graphInputKeys(normalizeGraphNodes(graph)) : [];
  const keys = Array.from(new Set(storageKey ? [...graphKeys, storageKey] : graphKeys)).filter(
    (key) => !isInlineInputKey(key)
  );
  if (keys.length > 0) {
    const allowed = await Promise.all(keys.map((key) => mayUseStorageKeyAsJobInput(key, caller.id, statKey)));
    if (allowed.some((ok) => !ok)) {
      return { status: 404, message: STORAGE_OBJECT_NOT_FOUND, title: 'Not Found' };
    }
  }
  const uniqueGraphKeys = Array.from(new Set(graphKeys)).filter((key) => !isInlineInputKey(key));
  if (uniqueGraphKeys.length > 0) {
    const plan = planOfCaller(caller);
    const limit = maxFileBytes(plan);
    const infos = await Promise.all(uniqueGraphKeys.map(async (key) => statKey(key)));
    for (const info of infos) {
      if (info && info.size > limit) {
        return { status: 413, message: fileTooLargeMessage(plan, info.size, isBillingConfigured()), title: 'Payload Too Large' };
      }
    }
  }
  return undefined;
}

interface JobSourceLookupInput {
  explicitSource: string | undefined;
  originalFilename: string;
  targetFormat: string;
  skipAutoAlto: boolean;
  uploadedBuffer: Buffer | null | undefined;
  inputBufferBase64: string | undefined;
  storageKey: string | undefined;
}

async function resolveJobSourceDef(input: JobSourceLookupInput): Promise<FormatDefinition | undefined> {
  const sourceDef = detectUploadedSourceFormat(input.originalFilename, input.explicitSource);
  if (input.explicitSource || input.skipAutoAlto || sourceDef?.id !== 'xml') return sourceDef;
  let prefix: Uint8Array | undefined;
  if (input.storageKey && !isInlineInputKey(input.storageKey)) {
    prefix = (await readObjectRange(s3Storage, input.storageKey, 0, ALTO_SNIFF_BYTES).catch(() => undefined)) ?? undefined;
  } else if (input.uploadedBuffer) {
    prefix = input.uploadedBuffer.subarray(0, ALTO_SNIFF_BYTES);
  } else if (input.inputBufferBase64) {
    prefix = Buffer.from(input.inputBufferBase64.slice(0, 5600), 'base64');
  }
  return promoteAltoXmlSource(sourceDef, undefined, input.targetFormat, prefix);
}

interface StoredInputCheck {
  key: string;
  ext: string;
  filename: string;
  /** True for the request's own storage key, whose size fills in a missing file size. */
  primary: boolean;
}

/** Every distinct stored object a job reads as an upload (its own key and the `import.upload` nodes of its graph), each with the format its own name declares. */
function collectStoredInputChecks(input: {
  storageKey: string | undefined;
  graph: JobGraph | undefined;
  sourceDef: { extension: string };
  originalFilename: string;
}): StoredInputCheck[] {
  const checks: StoredInputCheck[] = [];
  const seen = new Set<string>();
  const push = (key: string, ext: string, filename: string, primary: boolean) => {
    const dedupeKey = `${key}\0${ext}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    checks.push({ key, ext, filename, primary });
  };

  if (input.storageKey && !isInlineInputKey(input.storageKey)) {
    push(input.storageKey, input.sourceDef.extension, input.originalFilename, true);
  }
  if (input.graph) {
    for (const node of Object.values(normalizeGraphNodes(input.graph))) {
      if (node.op !== 'import.upload') continue;
      const nodeKey = typeof node.storageKey === 'string' ? node.storageKey.trim() : '';
      if (!nodeKey || isInlineInputKey(nodeKey)) continue;
      const nodeFilename = path.basename(nodeKey) || input.originalFilename;
      const nodeDef = detectUploadedSourceFormat(nodeFilename) ?? input.sourceDef;
      push(nodeKey, nodeDef.extension, nodeFilename, false);
    }
  }
  return checks;
}

type StoredInputVerdict = { size: number } | { refusal: { status: number; message: string; title: string } };

/** Checks that a stored upload exists, fits the plan, and starts with the bytes its extension declares. A spoofed file throws. */
async function verifyStoredInput(
  check: StoredInputCheck,
  plan: ReturnType<typeof planOfCaller>,
  statKey: StatFn = (key) => s3Storage.stat(key)
): Promise<StoredInputVerdict> {
  const refuse = (status: number, message: string, title: string): StoredInputVerdict => ({ refusal: { status, message, title } });
  const info = await statKey(check.key);
  if (!info) return refuse(404, STORAGE_OBJECT_NOT_FOUND, 'Not Found');
  if (info.size > maxFileBytes(plan)) return refuse(413, fileTooLargeMessage(plan, info.size, isBillingConfigured()), 'Payload Too Large');
  if (s3Storage.kind === 'remote') {
    // Reuse `info.size` from the memoized stat instead of triggering a second stat inside `readObjectHeader`.
    const header =
      info.size === 0
        ? Buffer.alloc(0)
        : await readObjectRange(s3Storage, check.key, 0, Math.min(info.size, OBJECT_HEADER_BYTES));
    if (!header) return refuse(400, 'Stored object is unavailable.', 'Storage File Missing');
    await assertNotSpoofedObject(s3Storage, check.key, info.size, header, check.ext, check.filename);
    return { size: info.size };
  }
  const stored = await s3Storage.getObject(check.key);
  if (!stored) return refuse(404, STORAGE_OBJECT_NOT_FOUND, 'Not Found');
  if (stored.filePath) {
    if (!fs.existsSync(stored.filePath)) {
      console.error(`Storage file missing on disk: "${stored.filePath}"`);
      return refuse(400, 'Stored object is unavailable.', 'Storage File Missing');
    }
    assertNotSpoofedFilePath(stored.filePath, check.ext, check.filename);
    return { size: info.size };
  }
  if (stored.size > 512 * 1024 * 1024) {
    return refuse(413, `Storage object size (${stored.size} bytes) exceeds in-memory buffer limit without a backing file path.`, 'Payload Too Large');
  }
  if (!stored.buffer || stored.buffer.length === 0) {
    return refuse(400, `Storage object for key "${check.key}" contains empty or unreadable file data.`, 'Empty Storage Object');
  }
  assertNotSpoofedFile(stored.buffer, check.ext, check.filename);
  return { size: info.size };
}

type UploadSessionVerdict =
  | { session: { key: string; filename: string; uploadLength: number } }
  | { refusal: { status: number; message: string; title: string } };

/** The completed upload session `uploadId` of `userId`, or why a job cannot read it. */
async function completedUploadSession(uploadId: string, userId: string): Promise<UploadSessionVerdict> {
  const session = await tusEngine.getSession(uploadId);
  if (!session) return { refusal: { status: 404, message: `Upload session "${uploadId}" not found or expired.`, title: 'Not Found' } };
  if (!session.completed) return { refusal: { status: 400, message: `Upload session "${uploadId}" is not completed yet.`, title: 'Bad Request' } };
  if (session.ownerUserId && session.ownerUserId !== userId) return { refusal: { status: 404, message: STORAGE_OBJECT_NOT_FOUND, title: 'Not Found' } };
  return { session };
}

/** The 422 that refuses named tasks, typed by the first cause it names. */
function namedTaskProblem(instanceUri: string, errors: Parameters<typeof namedTaskRefusal>[0]): NextResponse {
  const refusal = namedTaskRefusal(errors);
  return createProblemDetailsResponse(422, refusal.detail, instanceUri, 'Unprocessable Entity', refusal.type, undefined, refusal.invalidParams);
}

/**
 * The 422 of a graph, pipeline or named tasks that failed validation. Named tasks (no `prefix`) are typed by their first cause;
 * the others name the generic problem with the faults after `prefix`, or the `detail` given.
 */
function invalidGraphProblem(instanceUri: string, prefix: string | undefined, errors: Parameters<typeof namedTaskRefusal>[0], detail?: string): NextResponse {
  if (prefix === undefined && detail === undefined) return namedTaskProblem(instanceUri, errors);
  const text = detail ?? `${prefix}: ${errors.map((e) => e.message).join(' ')}`;
  return createProblemDetailsResponse(422, text, instanceUri, 'Unprocessable Entity', `${PROBLEM_TYPE_BASE}unprocessable-entity`, undefined, errors.map((e) => ({ name: e.path, reason: e.message })));
}

/**
 * The 422 for a saved credential a storage node of the graph names that the caller cannot use, worded by task for named tasks; the
 * 503 when the vault cannot be read; undefined when every credential is usable or the graph names none.
 */
async function storageCredentialsRefusal(graph: JobGraph | undefined, userId: string, where: { instanceUri: string; named: boolean }): Promise<NextResponse | undefined> {
  if (!graph) return undefined;
  try {
    const problems = await missingStorageCredentials(normalizeGraphNodes(graph), userId);
    return problems.length > 0 ? invalidGraphProblem(where.instanceUri, where.named ? undefined : 'Graph validation failed', problems) : undefined;
  } catch (err) {
    if (!(err instanceof CredentialsVaultPersistenceError)) throw err;
    return createProblemDetailsResponse(503, err.message, where.instanceUri, 'Service Unavailable');
  }
}

type TasksField = { tasks: PipelineTask[] } | { namedTasks: NamedTaskMap; duplicates: string[] } | { response: NextResponse };

type OptionsField = { options: ConversionOptions } | { response: NextResponse };
type GraphField = { graph: JobGraph } | { response: NextResponse };

/** The `options` field of a multipart job request, bounded and validated against `ConversionOptionsSchema`. */
function parseMultipartOptions(raw: string, instanceUri: string): OptionsField {
  const parsed = parseBoundedJsonField(raw);
  if (!parsed.ok) {
    return {
      response:
        parsed.kind === 'invalid_json'
          ? createProblemDetailsResponse(400, 'Invalid JSON string provided in "options" parameter.', instanceUri)
          : boundedJsonFieldProblem('options', parsed.kind, instanceUri),
    };
  }
  const optValidation = validateOrProblem(ConversionOptionsSchema, parsed.value, instanceUri);
  if (!optValidation.ok) return { response: optValidation.response };
  return { options: (parsed.value && typeof parsed.value === 'object' ? parsed.value : {}) as ConversionOptions };
}

/** The `graph` field of a multipart job request, bounded and validated against `JobGraphSchema`. */
function parseMultipartGraph(raw: string, instanceUri: string): GraphField {
  const parsed = parseBoundedJsonField(raw);
  if (!parsed.ok) {
    return {
      response:
        parsed.kind === 'invalid_json'
          ? createProblemDetailsResponse(400, 'Invalid JSON string provided in "graph" parameter.', instanceUri)
          : boundedJsonFieldProblem('graph', parsed.kind, instanceUri),
    };
  }
  if (!parsed.value || typeof parsed.value !== 'object') {
    return { response: createProblemDetailsResponse(422, 'Request validation failed: graph must be an object', instanceUri) };
  }
  const graph = parsed.value as JobGraph;
  const graphValidation = validateOrProblem(JobGraphSchema, graph, instanceUri);
  return graphValidation.ok ? { graph } : { response: graphValidation.response };
}

/** The `tasks` field of a multipart request: the JSON of a pipeline array or of an object of named tasks, validated. */
function parseMultipartTasks(raw: string, instanceUri: string): TasksField {
  const field = parseBoundedJsonField(raw);
  if (!field.ok) {
    return {
      response:
        field.kind === 'invalid_json'
          ? createProblemDetailsResponse(400, 'Invalid JSON string provided in "tasks" parameter.', instanceUri)
          : boundedJsonFieldProblem('tasks', field.kind, instanceUri),
    };
  }
  const parsed = field.value;
  if (isNamedTaskMap(parsed)) {
    const validation = validateOrProblem(NamedTaskMapSchema, parsed, instanceUri);
    return validation.ok ? { namedTasks: parsed, duplicates: duplicateKeys(raw) } : { response: validation.response };
  }
  if (!Array.isArray(parsed)) {
    const reason = 'must be an array or an object of named tasks';
    return {
      response: createProblemDetailsResponse(422, `Request validation failed: tasks ${reason}`, instanceUri, 'Unprocessable Entity', `${PROBLEM_TYPE_BASE}unprocessable-entity`, undefined, [{ name: 'tasks', reason }]),
    };
  }
  for (const task of parsed) {
    const validation = validateOrProblem(PipelineTaskSchema, task, instanceUri);
    if (!validation.ok) return { response: validation.response };
  }
  return { tasks: parsed };
}

/** The tasks of an object of named tasks as a list, in the order sent. */
function namedTaskList(namedTasks: NamedTaskMap | undefined): NamedTask[] | undefined {
  return namedTasks && Object.values(namedTasks);
}

/** Sets `pages` from `page` on the options of a job and of each of its tasks (a pipeline stage or a named task) and checks the range syntax; the message of the first range that is not valid, else undefined. */
function normalizePageRanges(options: ConversionOptions | undefined, stages: ReadonlyArray<{ options?: ConversionOptions }> | undefined): string | undefined {
  for (const target of [options, ...(stages ?? []).map((stage) => stage.options)]) {
    if (!target) continue;
    if (!target.pages && target.page) target.pages = String(target.page);
    if (!target.pages) continue;
    try {
      validatePageRangeSyntax(target.pages);
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }
  return undefined;
}

/**
 * The graph the named tasks of a request run as. Their names are refused first (a huge request is not walked), then the uploads
 * the tasks name are resolved, as a top-level `uploadId` is.
 */
async function namedTasksGraph(
  namedTasks: NamedTaskMap,
  request: { duplicates: string[]; graphGiven: boolean; user: User; instanceUri: string }
): Promise<{ graph: JobGraph } | { response: NextResponse }> {
  const { duplicates, graphGiven, user, instanceUri } = request;
  if (graphGiven) {
    return { response: createProblemDetailsResponse(422, 'Send either "graph" or named "tasks", not both.', instanceUri, 'Unprocessable Entity', undefined, undefined, [{ name: 'tasks', reason: 'cannot be combined with graph' }]) };
  }
  const nameErrors = namedTaskNameErrors(Object.keys(namedTasks), user.tier, duplicates);
  if (nameErrors.length > 0) return { response: namedTaskProblem(instanceUri, nameErrors) };
  const uploadKeys: Record<string, string> = {};
  for (const id of new Set(Object.values(namedTasks).flatMap((task) => (task.upload_id ? [task.upload_id] : [])))) {
    const resolved = await completedUploadSession(id, user.id);
    if ('refusal' in resolved) return { response: createProblemDetailsResponse(resolved.refusal.status, resolved.refusal.message, instanceUri, resolved.refusal.title) };
    uploadKeys[id] = resolved.session.key;
  }
  const translation = namedTasksToJobGraph(namedTasks, uploadKeys);
  return translation.ok ? { graph: translation.graph } : { response: namedTaskProblem(instanceUri, translation.errors) };
}

async function verifyAllStoredInputs(
  params: Parameters<typeof collectStoredInputChecks>[0],
  plan: ReturnType<typeof planOfCaller>,
  statKey: StatFn
): Promise<{ refusal?: { status: number; message: string; title: string }; primarySize?: number }> {
  const storedChecks = collectStoredInputChecks(params);
  const results = await Promise.all(storedChecks.map((check) => verifyStoredInput(check, plan, statKey)));
  let primarySize: number | undefined;
  for (const [i, result] of results.entries()) {
    if ('refusal' in result) return { refusal: result.refusal };
    if (storedChecks[i].primary) primarySize = result.size;
  }
  return { primarySize };
}

function withMultipartRelease(handler: (req: NextRequest) => Promise<Response>) {
  return async (req: NextRequest): Promise<Response> => {
    try {
      return await handler(req);
    } finally {
      await releaseMultipartForm(req);
    }
  };
}

function parseMultipartExport(raw: string, instanceUri: string): { exportSpec: JobPresetExportSpec } | { response: NextResponse } {
  const parsed = parseBoundedJsonField(raw);
  if (!parsed.ok) {
    return {
      response:
        parsed.kind === 'invalid_json'
          ? createProblemDetailsResponse(400, 'Invalid JSON string provided in "export" parameter.', instanceUri)
          : boundedJsonFieldProblem('export', parsed.kind, instanceUri),
    };
  }
  if (!parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    return { response: createProblemDetailsResponse(400, 'The "export" field must be a JSON object.', instanceUri) };
  }
  return { exportSpec: parsed.value as JobPresetExportSpec };
}

function mergeJsonPresetInput(
  validBody: Record<string, unknown>,
  current: {
    originalFilename: string;
    sourceFormatParam: string | undefined;
    storageKey: string | undefined;
    uploadId: string | undefined;
    inputBufferBase64: string | undefined;
    fileSize: number;
  }
) {
  const rawInput = validBody.input;
  const nested =
    rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
      ? (rawInput as JobPresetInputSpec)
      : undefined;
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const presetId = str(validBody.presetId) || undefined;
  const rawExport = validBody.export;
  const exportSpec =
    rawExport && typeof rawExport === 'object' && !Array.isArray(rawExport)
      ? (rawExport as JobPresetExportSpec)
      : undefined;
  if (!nested) return { ...current, presetId, exportSpec };
  return {
    originalFilename: current.originalFilename || sanitizeInboundFilename(str(nested.filename)),
    sourceFormatParam: current.sourceFormatParam || str(nested.sourceFormat) || undefined,
    storageKey: current.storageKey || str(nested.storageKey) || undefined,
    uploadId: current.uploadId || str(nested.uploadId) || undefined,
    inputBufferBase64:
      current.inputBufferBase64 || (typeof nested.inputBufferBase64 === 'string' ? nested.inputBufferBase64 : undefined),
    fileSize: current.fileSize || Number(nested.fileSize) || 0,
    presetId,
    exportSpec,
  };
}

function readMultipartPresetFields(
  formData: FormData,
  instanceUri: string
): { response: NextResponse } | { presetId: string | undefined; exportSpec: JobPresetExportSpec | undefined } {
  const rawPresetId = formData.get('presetId');
  const presetId = typeof rawPresetId === 'string' && rawPresetId.trim() ? rawPresetId.trim() : undefined;
  const exportRaw = formData.get('export');
  if (typeof exportRaw !== 'string' || !exportRaw) {
    return { presetId, exportSpec: undefined };
  }
  const parsedExport = parseMultipartExport(exportRaw, instanceUri);
  if ('response' in parsedExport) return parsedExport;
  return { presetId, exportSpec: parsedExport.exportSpec };
}

async function applyOptionalJobPreset(
  params: Parameters<typeof resolveJobPreset>[0],
  instanceUri: string
): Promise<
  | { response: NextResponse }
  | {
      targetFormat: string;
      sourceFormatParam: string | undefined;
      options: ConversionOptions;
      tasks: PipelineTask[] | undefined;
      namedTasks: NamedTaskMap | undefined;
      graph: JobGraph | undefined;
    }
> {
  const resolved = await resolveJobPreset(params);
  if (!resolved.ok) {
    return { response: createProblemDetailsResponse(resolved.status, resolved.detail, instanceUri, resolved.title) };
  }
  return {
    targetFormat: resolved.targetFormat,
    sourceFormatParam: resolved.sourceFormat,
    options: resolved.options,
    tasks: resolved.tasks,
    namedTasks: resolved.namedTasks,
    graph: resolved.graph,
  };
}

function unhandledJobErrorResponse(
  error: unknown,
  instanceUri: string,
  rateLimit: Parameters<typeof withRateLimitHeaders>[1]
): NextResponse {
  if (error instanceof PresetStoreUnavailableError) {
    return withRateLimitHeaders(createProblemDetailsResponse(503, error.message, instanceUri, 'Service Unavailable'), rateLimit);
  }
  const deadlineProblem = deadlineErrorResponse(error, instanceUri);
  if (deadlineProblem) return withRateLimitHeaders(deadlineProblem, rateLimit);
  const limitStatus = payloadLimitStatus(error);
  if (limitStatus !== null) {
    return withRateLimitHeaders(
      createProblemDetailsResponse(limitStatus, error instanceof Error ? error.message : String(error), instanceUri, 'Payload Too Large', undefined, undefined, undefined, {
        code: refusalCodeOf(error),
      }),
      rateLimit
    );
  }
  console.error('[Jobs] Unhandled job enqueue error:', error);
  return withRateLimitHeaders(createProblemDetailsResponse(500, 'Internal server error', instanceUri, 'Internal Server Error'), rateLimit);
}

function inlineBase64TooLargeResponse(inputBufferBase64: string | undefined, instanceUri: string): NextResponse | null {
  if (!inputBufferBase64) return null;
  const approxBytes = Math.floor((inputBufferBase64.length * 3) / 4);
  if (approxBytes <= INLINE_JOB_PAYLOAD_MAX_BYTES) return null;
  return createProblemDetailsResponse(
    413,
    'Base64 payload exceeds the 32 MiB inline boundary. For files larger than 32 MiB, use /api/v1/uploads direct multipart or /api/v1/uploads/tus resumable upload.',
    instanceUri,
    'Payload Too Large'
  );
}

interface UploadAndPresetState {
  presetId: string | undefined;
  userId: string;
  targetFormat: string;
  sourceFormatParam: string | undefined;
  options: ConversionOptions;
  tasks: PipelineTask[] | undefined;
  namedTasks: NamedTaskMap | undefined;
  graph: JobGraph | undefined;
  storageKey: string | undefined;
  uploadId: string | undefined;
  originalFilename: string;
  fileSize: number;
  hasInlinePayload: boolean;
  exportSpec: JobPresetExportSpec | undefined;
}

async function resolveUploadAndPreset(
  state: UploadAndPresetState,
  instanceUri: string
): Promise<
  | { response: NextResponse }
  | Pick<
      UploadAndPresetState,
      'targetFormat' | 'sourceFormatParam' | 'options' | 'tasks' | 'namedTasks' | 'graph' | 'storageKey' | 'originalFilename' | 'fileSize'
    >
> {
  let { storageKey, originalFilename, fileSize } = state;
  if (state.uploadId && !storageKey) {
    const resolved = await completedUploadSession(state.uploadId, state.userId);
    if ('refusal' in resolved) {
      return { response: createProblemDetailsResponse(resolved.refusal.status, resolved.refusal.message, instanceUri, resolved.refusal.title) };
    }
    storageKey = resolved.session.key;
    if (!originalFilename) originalFilename = sanitizeInboundFilename(resolved.session.filename, 'upload');
    if (!fileSize) fileSize = resolved.session.uploadLength;
  }

  const preset = await applyOptionalJobPreset(
    {
      presetId: state.presetId,
      userId: state.userId,
      targetFormat: state.targetFormat,
      sourceFormat: state.sourceFormatParam,
      options: state.options,
      tasks: state.tasks,
      namedTasks: state.namedTasks,
      graph: state.graph,
      storageKey,
      uploadId: state.uploadId,
      hasInlinePayload: state.hasInlinePayload,
      exportSpec: state.exportSpec,
    },
    instanceUri
  );
  if ('response' in preset) return preset;

  const pageRangeError = normalizePageRanges(preset.options, preset.tasks ?? namedTaskList(preset.namedTasks));
  if (pageRangeError !== undefined) {
    return { response: createProblemDetailsResponse(422, pageRangeError, instanceUri, 'Unprocessable Entity') };
  }

  return { ...preset, storageKey, originalFilename, fileSize };
}

export const POST = withinSingleRequest(admittingNewFiles(withMultipartRelease(async function POST(req: NextRequest) {
  const instanceUri = req.nextUrl?.pathname || '/api/v1/jobs';

  // 1. Guard check: Authenticate API key or user session with 'convert:write' scope
  const auth = await validateApiAccess(req, { requiredUnits: 0, requiredScope: 'convert:write' });
  if (!auth.authorized || !auth.user) {
    return withRateLimitHeaders(createProblemDetailsResponse(auth.status ?? 401, auth.error ?? 'Unauthorized', instanceUri, undefined, auth.problemType, authErrorHeaders(auth)), auth.rateLimit);
  }

  // 1b. Idempotency Check
  const rawIdempotencyKey = req.headers.get('idempotency-key');
  let idempotencyCtx: IdempotencyContext | undefined;
  if (rawIdempotencyKey !== null) {
    const precheck = await acquireIdempotency(req, auth.user.id, rawIdempotencyKey, instanceUri);
    if (precheck.response) return withRateLimitHeaders(precheck.response, auth.rateLimit);
    idempotencyCtx = precheck.context;
  }

  // Only a success is kept under the key, and the answer stands whatever the idempotency store does: a store failure after
  // a conversion was charged must not turn its success into an error the client would retry, and pay for again.
  const reply = async (res: NextResponse | Response) =>
    withRateLimitHeaders(await replyUnderKey(idempotencyCtx, res, instanceUri), auth.rateLimit);

  const quota = await redisKeyStore.getQuotaUsage(auth.user.id);
  if (quota.remaining <= 0) return reply(conversionRefusalResponse(creditsUsedUp(auth.user, quota, 1), instanceUri));

  const fail = async (
    status: number,
    message: string,
    title: string = 'Bad Request',
    invalidParams?: Array<{ name: string; reason: string }>,
    headers?: Record<string, string>,
    extensions?: Record<string, unknown>
  ) => reply(createProblemDetailsResponse(status, message, instanceUri, title, undefined, headers, invalidParams, extensions));

  try {
    // At most five conversions in flight (queued plus running) for an anonymous or free caller. A refusal is not
    // stored as the answer of the idempotency key: the same request may succeed once a job has finished.
    const room = await mayEnqueue(auth.user.id, auth.user.tier);
    if (!room.allowed) {
      await releaseKey(idempotencyCtx, instanceUri);
      return withRateLimitHeaders(concurrencyLimitResponse(room.limit, instanceUri), auth.rateLimit);
    }
    const contentType = req.headers.get('content-type') || '';
    let originalFilename = '';
    let targetFormat = '';
    let sourceFormatParam: string | undefined;
    let options: ConversionOptions = {};
    let tasks: PipelineTask[] | undefined;
    let namedTasks: NamedTaskMap | undefined;
    let duplicateTaskNames: string[] = [];
    let graph: JobGraph | undefined;
    let storageKey: string | undefined;
    let uploadId: string | undefined;
    let inputBufferBase64: string | undefined;
    let fileSize = 0;
    let webhookUrl: string | undefined;
    let webhookSecret: string | undefined;
    let presetId: string | undefined;
    let exportSpec: JobPresetExportSpec | undefined;
    let uploadedBuffer: Buffer | null = null;
    let fileMeta: { name: string; type: string; size: number } | null = null;

    if (contentType.includes('multipart/form-data')) {
      const parsedMultipart = await readMultipartForm(req);
      if (parsedMultipart.malformed) {
        return await fail(400, 'Invalid or malformed multipart/form-data body.');
      }
      const formData = parsedMultipart.form;
      const file = formData.get('file') as File | null;
      targetFormat = ((formData.get('targetFormat') as string) || '').trim();
      sourceFormatParam = ((formData.get('sourceFormat') as string) || '').trim() || undefined;
      storageKey = ((formData.get('storageKey') as string) || '').trim() || undefined;
      uploadId = ((formData.get('uploadId') as string) || '').trim() || undefined;
      webhookUrl = ((formData.get('webhookUrl') as string) || '').trim() || undefined;
      webhookSecret = ((formData.get('webhookSecret') as string) || '').trim() || undefined;
      const presetFields = readMultipartPresetFields(formData, instanceUri);
      if ('response' in presetFields) return reply(presetFields.response);
      presetId = presetFields.presetId;
      exportSpec = presetFields.exportSpec;

      const optionsRaw = formData.get('options') as string | null;
      if (optionsRaw) {
        const field = parseMultipartOptions(optionsRaw, instanceUri);
        if ('response' in field) return reply(field.response);
        options = field.options;
      }

      const graphRaw = formData.get('graph') as string | null;
      if (graphRaw) {
        const field = parseMultipartGraph(graphRaw, instanceUri);
        if ('response' in field) return reply(field.response);
        graph = field.graph;
      }

      const tasksRaw = formData.get('tasks') as string | null;
      if (tasksRaw) {
        const field = parseMultipartTasks(tasksRaw, instanceUri);
        if ('response' in field) return reply(field.response);
        if ('namedTasks' in field) {
          namedTasks = field.namedTasks;
          duplicateTaskNames = field.duplicates;
        } else {
          tasks = field.tasks;
        }
      }

      if (file && file instanceof Blob && file.size > 0) {
        if (file.size > INLINE_JOB_PAYLOAD_MAX_BYTES) {
          return reply(
            createProblemDetailsResponse(
              413,
              'File size exceeds the 32 MiB inline payload boundary. For files larger than 32 MiB, use /api/v1/uploads direct multipart or /api/v1/uploads/tus resumable upload.',
              instanceUri,
              'Payload Too Large'
            )
          );
        }

        originalFilename = sanitizeInboundFilename(file.name, 'upload');
        fileSize = file.size;

        const arrayBuffer = await file.arrayBuffer();
        uploadedBuffer = Buffer.from(arrayBuffer);
        fileMeta = {
          name: originalFilename,
          type: file.type || 'application/octet-stream',
          size: file.size,
        };
      }
    } else {
      // JSON body
      const read = await readBoundedJson(req, INLINE_JSON_BODY_MAX_BYTES, instanceUri, INLINE_JOB_PAYLOAD_MAX_BYTES);
      if ('refusal' in read) return reply(read.refusal);
      const { text: bodyText, value: body } = read;

      const bodyValidation = validateOrProblem(JobCreateRequestSchema, body, instanceUri);
      if (!bodyValidation.ok) {
        return reply(bodyValidation.response);
      }

      const validBody = (body && typeof body === 'object' ? body : {}) as Record<string, any>;
      originalFilename = sanitizeInboundFilename(validBody.filename || validBody.originalFilename || '');
      targetFormat = (validBody.targetFormat || '').trim();
      sourceFormatParam = (validBody.sourceFormat || '').trim() || undefined;
      options = validBody.options && typeof validBody.options === 'object' ? validBody.options : {};
      if (validBody.tasks && Array.isArray(validBody.tasks)) {
        tasks = validBody.tasks;
      } else if (isNamedTaskMap(validBody.tasks)) {
        namedTasks = validBody.tasks;
        duplicateTaskNames = duplicateKeys(bodyText, 'tasks');
      }
      if (validBody.graph && typeof validBody.graph === 'object') {
        graph = validBody.graph as JobGraph;
      }
      storageKey = (validBody.storageKey || '').trim() || undefined;
      uploadId = (validBody.uploadId || '').trim() || undefined;
      inputBufferBase64 = validBody.inputBufferBase64;
      fileSize = Number(validBody.fileSize) || 0;
      webhookUrl = (validBody.webhookUrl || '').trim() || undefined;
      webhookSecret = (validBody.webhookSecret || '').trim() || undefined;
      const mergedPreset = mergeJsonPresetInput(validBody, { originalFilename, sourceFormatParam, storageKey, uploadId, inputBufferBase64, fileSize });
      ({ originalFilename, sourceFormatParam, storageKey, uploadId, inputBufferBase64, fileSize, presetId, exportSpec } = mergedPreset);

      const base64TooLarge = inlineBase64TooLargeResponse(inputBufferBase64, instanceUri);
      if (base64TooLarge) return reply(base64TooLarge);
    }

    const resolvedWebhook = resolveEffectiveWebhook(webhookUrl, webhookSecret, auth.apiKey?.webhookUrl, auth.apiKey?.webhookSecret, auth.apiKey?.id);
    if (resolvedWebhook.error) return await fail(400, resolvedWebhook.error);
    const { webhookUrl: effectiveWebhookUrl, webhookSecret: effectiveWebhookSecret, webhookKeyId } = resolvedWebhook;

    const prepared = await resolveUploadAndPreset(
      { presetId, userId: auth.user.id, targetFormat, sourceFormatParam, options, tasks, namedTasks, graph, storageKey, uploadId, originalFilename, fileSize, hasInlinePayload: Boolean(uploadedBuffer || inputBufferBase64), exportSpec },
      instanceUri
    );
    if ('response' in prepared) return reply(prepared.response);
    ({ targetFormat, sourceFormatParam, options, tasks, namedTasks, graph, storageKey, originalFilename, fileSize } = prepared);

    if (namedTasks) {
      const named = await namedTasksGraph(namedTasks, { duplicates: duplicateTaskNames, graphGiven: graph !== undefined, user: auth.user, instanceUri });
      if ('response' in named) return reply(named.response);
      graph = named.graph;
    }

    // 1b'. Refuse what could not be sealed or masked later, before any job exists or is charged.
    const limitProblems = checkSubmissionLimits({ graph, tasks });
    if (limitProblems.length > 0) {
      return await fail(
        400,
        'The graph or tasks exceed the limits for storing job credentials securely.',
        'Bad Request',
        limitProblems.map((p) => ({ name: p.name, reason: p.reason }))
      );
    }

    // 1c. Validate JobGraph or adapt legacy tasks into JobGraph
    const submittedGraph = graph;
    if (graph) {
      const graphValidation = validateJobGraph(graph, {
        userTier: auth.user.tier,
        sourceFormat: sourceFormatParam,
        sourceFilename: originalFilename,
      });
      if (!graphValidation.valid) {
        return reply(invalidGraphProblem(instanceUri, namedTasks ? undefined : 'Graph validation failed', graphValidation.errors));
      }
    } else if (tasks && tasks.length > 0) {
      try {
        graph = linearTasksToJobGraph(
          {
            storageKey,
            sourceFormat: sourceFormatParam,
            filename: originalFilename,
          },
          tasks
        );
      } catch (err) {
        if (!(err instanceof JobGraphValidationError)) {
          throw err;
        }
        return reply(invalidGraphProblem(instanceUri, undefined, err.errors, err.message));
      }
      const graphValidation = validateJobGraph(graph, {
        userTier: auth.user.tier,
        sourceFormat: sourceFormatParam,
        sourceFilename: originalFilename,
      });
      if (!graphValidation.valid) {
        return reply(invalidGraphProblem(instanceUri, 'Pipeline tasks validation failed', graphValidation.errors));
      }
      // The job produces the final task's output, which overrides the top-level targetFormat.
      const finalOutputFormat = linearGraphOutputFormat(graphValidation);
      if (finalOutputFormat) {
        targetFormat = finalOutputFormat;
      }
    }

    const credentialsRefusal = await storageCredentialsRefusal(graph, auth.user.id, { instanceUri, named: Boolean(namedTasks) });
    if (credentialsRefusal) return reply(credentialsRefusal);

    // A graph that only moves files would cost nothing (policy entry 15), so it is refused before anything is reserved.
    const reservedUnits = unitsToReserve(graph);
    if (graph && reservedUnits === 0) {
      return reply(createProblemDetailsResponse(422, GRAPH_WITHOUT_CONVERSION_DETAIL, instanceUri, 'Unprocessable Entity', GRAPH_WITHOUT_CONVERSION_PROBLEM_TYPE));
    }

    if (tasks && tasks.length > 0 && !targetFormat) {
      targetFormat = (tasks[tasks.length - 1].targetFormat || '').trim();
    }

    if (graph && !targetFormat) {
      targetFormat = graphTargetFormat(graph, sourceFormatParam, originalFilename);
    }

    if (!storageKey && graph && !inputBufferBase64 && !uploadedBuffer) {
      const graphNodes = normalizeGraphNodes(graph);
      const uploadNode = Object.values(graphNodes).find((n) => n.op === 'import.upload') as { storageKey?: string } | undefined;
      if (uploadNode?.storageKey && !isInlineInputKey(uploadNode.storageKey)) {
        storageKey = uploadNode.storageKey;
      }
    }

    if (!originalFilename && storageKey && !isInlineInputKey(storageKey)) {
      originalFilename = sanitizeInboundFilename(storageKey.split('/').pop()) || 'file';
    }

    const hasImportUrl = graph && (graphHasCapture(graph) || hasRemoteImport(normalizeGraphNodes(graph)));

    if (!targetFormat) {
      return await fail(400, 'Missing required parameter: "targetFormat".');
    }

    const missingInputError = missingJobInputError({ storageKey, inputBufferBase64, uploadedBuffer, hasImportUrl, graph });
    if (missingInputError) return await fail(400, missingInputError);

    const statKey = createStatMemo();

    // Authorize a caller-supplied key, and hold every stored file of a graph to the plan limit, before anything reads the object.
    const inputRefusal = await storedInputRefusal(storageKey, graph, auth.user, statKey);
    if (inputRefusal) return await fail(inputRefusal.status, inputRefusal.message, inputRefusal.title);

    const callerPlan = planOfCaller(auth.user);

    // Resolve source format definition
    let sourceDef = await resolveJobSourceDef({ explicitSource: sourceFormatParam, originalFilename, targetFormat, skipAutoAlto: Boolean(tasks || graph), uploadedBuffer, inputBufferBase64, storageKey });

    if (!sourceDef && hasImportUrl && graph) {
      ({ sourceDef, originalFilename } = graphSourceWithoutFile(graph, originalFilename));
    }

    if (!sourceDef) {
      return await fail(400, `Could not identify source format for file "${originalFilename}".`);
    }

    // Fail-closed verification against spoofed file extensions using initial-byte MIME magic sniffing
    try {
      if (uploadedBuffer) {
        assertNotSpoofedFile(uploadedBuffer, sourceDef.extension, originalFilename);
      }
      if (inputBufferBase64) {
        const decodedBuf = Buffer.from(inputBufferBase64, 'base64');
        assertNotSpoofedFile(decodedBuf, sourceDef.extension, originalFilename);
      }

      const verification = await verifyAllStoredInputs(
        { storageKey, graph, sourceDef, originalFilename },
        callerPlan,
        statKey
      );
      if (verification.refusal) return await fail(verification.refusal.status, verification.refusal.message, verification.refusal.title);
      if (!fileSize && verification.primarySize !== undefined) fileSize = verification.primarySize;
    } catch (err: any) {
      const refusal = spoofCheckRefusal(err);
      if (refusal) return await fail(refusal.status, err.message, refusal.title, undefined, undefined, { code: refusal.code });
      const storageProblem = describeStorageError(err);
      if (storageProblem) {
        return await fail(storageProblem.status, storageProblem.detail, storageProblem.title, undefined, storageProblem.headers);
      }
      console.error(`Storage file verification error: ${err instanceof Error ? err.message : String(err)}`);
      return await fail(400, 'Stored object is unavailable.', 'Storage File Missing');
    }

    const resolvedTarget = resolveDirectTargetForJob(targetFormat, sourceDef, options, Boolean(tasks || graph));
    if ('error' in resolvedTarget) return await fail(400, resolvedTarget.error);
    const { targetDef } = resolvedTarget;

    // A website capture on a server that has it off, an engine the conversion does not list, or a version that is not installed, is refused before anything is reserved.
    try {
      assertGraphCaptureAllowed(submittedGraph);
      await checkSubmittedEngineChoices({ sourceFormat: sourceDef.id, targetFormat: targetDef.id, options, tasks, graph: submittedGraph });
    } catch (err) {
      if (typedFailureOf(err) === undefined) throw err;
      return reply(typedFailureProblem(err, instanceUri));
    }

    const unit = await reserveConversionUnit(auth.user, creditsToReserve(graph, reservedUnits, sourceDef.id, targetDef.id));
    if (!unit.reserved) return reply(conversionRefusalResponse(unit.refusal, instanceUri));

    const submission: ReservedSubmission = {
      user: auth.user,
      sourceDef,
      targetDef,
      originalFilename,
      fileSize,
      options,
      graph,
      tasks,
      namedTasks: namedTasks !== undefined,
      input: { storageKey, uploadedBuffer, fileMeta, inputBufferBase64 },
      statStorageKey: statKey,
      webhookUrl: effectiveWebhookUrl,
      webhookSecret: effectiveWebhookSecret,
      webhookKeyId,
    };
    return reply(await withReservedUnit(unit.reservationId, (reserved) => queueReserved(submission, reserved)));
  } catch (error: unknown) {
    await releaseKey(idempotencyCtx, instanceUri);
    if (error instanceof SecretSealError && error.code === 'PLAINTEXT_TOO_LARGE') {
      return fail(400, 'A URL, header, or signing credential is too large to store securely.');
    }
    if (error instanceof SealingKeyConfigError) {
      // The detail names server configuration, so it stays in the server log.
      console.error('[Jobs] Job secret sealing is not configured:', error.message);
      return fail(
        503,
        'Job credentials cannot be stored securely right now. Try again later.',
        'Service Unavailable'
      );
    }
    if (error instanceof QueueUnavailableError) {
      // The queue could not store the job: release the quota reservation and let the client retry.
      return fail(503, QUEUE_UNAVAILABLE_DETAIL, 'Service Unavailable', undefined, queueRetryAfterHeaders());
    }
    const storageProblem = describeStorageError(error);
    if (storageProblem) {
      return fail(storageProblem.status, storageProblem.detail, storageProblem.title, undefined, storageProblem.headers);
    }
    if (error instanceof JobDeadlineError) {
      // The detail names a deadline setting, so it stays in the server log.
      console.error('[Jobs] Invalid deadline setting or input:', error);
      return fail(500, 'Internal server error', 'Internal Server Error');
    }
    const fallback = unhandledJobErrorResponse(error, instanceUri, auth.rateLimit);
    return fallback;
  }
})));

/** Stores an input that came in the request body as an upload, and answers its key. */
function storeRequestInput(buffer: Buffer, file: { name: string; type: string; size: number }, ownerUserId: string): Promise<string> {
  return storeUploadedBuffer(s3Storage, buffer, file, ownerUserId);
}

/** The input of a submission as the request gave it: a key it named, a multipart file, or base64 in the body. */
interface SubmittedInput {
  storageKey: string | undefined;
  uploadedBuffer: Buffer | null;
  fileMeta: { name: string; type: string; size: number } | null;
  inputBufferBase64: string | undefined;
}

/**
 * The input a job or graph reads: a key it named, or the input sent in the request body (multipart or inline base64), stored
 * in the object store so Redis never holds multi-megabyte file payloads. Only a submission that passed every check and holds
 * its units gets here, so a refused request stores nothing.
 */
async function storedRequestInput(
  input: SubmittedInput,
  file: { filename: string; mimeType: string },
  ownerUserId: string
): Promise<{ storageKey?: string; knownBytes?: number; spilledKey?: string }> {
  const { storageKey, uploadedBuffer, fileMeta, inputBufferBase64 } = input;
  if (storageKey && !isInlineInputKey(storageKey)) return { storageKey };
  if (uploadedBuffer && fileMeta) {
    const key = await storeRequestInput(uploadedBuffer, fileMeta, ownerUserId);
    return { storageKey: key, knownBytes: uploadedBuffer.length, spilledKey: key };
  }
  if (!inputBufferBase64) return {};
  const decoded = Buffer.from(inputBufferBase64, 'base64');
  const key = await storeRequestInput(decoded, { name: file.filename || 'input', type: file.mimeType, size: decoded.length }, ownerUserId);
  return { storageKey: key, knownBytes: decoded.length, spilledKey: key };
}

function missingJobInputError(input: {
  storageKey: string | undefined;
  inputBufferBase64: string | undefined;
  uploadedBuffer: Buffer | null;
  hasImportUrl: boolean | undefined;
  graph: JobGraph | undefined;
}): string | undefined {
  const hasDirectInput = Boolean(input.storageKey || input.inputBufferBase64 || input.uploadedBuffer);
  if (!hasDirectInput && !input.hasImportUrl) {
    return 'Missing input file data. Please upload a "file" or provide "uploadId" / "storageKey" / "inputBufferBase64".';
  }
  if (input.graph && !hasDirectInput && hasUnboundUploadNode(normalizeGraphNodes(input.graph))) {
    return 'Graph import.upload node requires a "storageKey" or an uploaded request file.';
  }
  return undefined;
}

function resolveDirectTargetForJob(
  targetFormat: string,
  sourceDef: FormatDefinition,
  options: ConversionOptions,
  isMultiStage: boolean
): { targetDef: FormatDefinition } | { error: string } {
  const cleanTarget = targetFormat.toLowerCase().replace(/^\./, '').trim();
  const targetDef = getFormatByExtension(cleanTarget) ?? resolveTaskDrivenTargetDef(cleanTarget, options);
  if (!targetDef) return { error: `Unsupported target format "${targetFormat}".` };
  if (!isMultiStage && !sourceDef.targetFormats.includes(cleanTarget) && !canConvertPair(sourceDef.id, targetDef.id, options)) {
    return {
      error: `Conversion from ${sourceDef.id.toUpperCase()} to ${targetDef.id.toUpperCase()} is not currently supported.${unsupportedPairGuidance(sourceDef, targetDef.id)}`,
    };
  }
  return { targetDef };
}

/** Whether any `import.upload` node omits `storageKey` or names the inline placeholder. */
function isUnboundUploadKey(storageKey: unknown): boolean {
  const raw = typeof storageKey === 'string' ? storageKey.trim() : '';
  return raw === '' || isInlineInputKey(raw);
}

function hasUnboundUploadNode(nodes: ReturnType<typeof normalizeGraphNodes>): boolean {
  return Object.values(nodes).some((node) => node.op === 'import.upload' && isUnboundUploadKey(node.storageKey));
}

/** The nodes of a graph with each import.upload node that names the request's own input (`inline` or omitted) reading `storageKey`. */
function withInlineInputStored(nodes: ReturnType<typeof normalizeGraphNodes>, storageKey: string): ReturnType<typeof normalizeGraphNodes> {
  return Object.fromEntries(
    Object.entries(nodes).map(([id, node]) => [id, node.op === 'import.upload' && isUnboundUploadKey(node.storageKey) ? { ...node, storageKey } : node])
  );
}

const PDF_GRAPH_NODE_OPS = new Set([
  'ocr',
  'pdf.watermark',
  'pdf.protect',
  'pdf.unlock',
  'pdf.extract-pages',
  'pdf.delete-pages',
  'pdf.reorder-pages',
  'pdf.rotate-pages',
  'pdf.sign',
  'pdf.redact',
]);

function resolveGraphFallbackFormat(
  nodes: ReturnType<typeof normalizeGraphNodes>[string][],
  sourceFormat?: string,
  filename = ''
): string {
  if (sourceFormat) return sourceFormat;
  const fromName = detectUploadedSourceFormat(filename)?.id;
  if (fromName) return fromName;
  for (const node of nodes) {
    if (node.op === 'import.upload' && typeof node.storageKey === 'string') {
      const detected = detectUploadedSourceFormat(node.storageKey)?.id;
      if (detected) return detected;
    } else if (storageImportFileName(node)) {
      const detected = detectUploadedSourceFormat(storageImportFileName(node) as string)?.id;
      if (detected) return detected;
    } else if (node.op === 'import.url' && typeof node.url === 'string') {
      try {
        const detected = detectUploadedSourceFormat(new URL(node.url).pathname)?.id;
        if (detected) return detected;
      } catch {
        // ignore invalid url
      }
    }
  }
  return '';
}

/** Whether a graph draws a web page: it then has no file of its own. */
function graphHasCapture(graph: JobGraph): boolean {
  return Object.values(normalizeGraphNodes(graph)).some((node) => node.op === 'capture.website');
}

/**
 * The source format and file name of a graph that has no file of its own: those of the object its first remote import names, or, for
 * a graph that captures a page, the HTML of the page.
 */
function sanitizeInboundFilename(raw: unknown, fallback = ''): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed ? sanitizeNodeOutputFilename(trimmed, fallback || 'upload') : fallback;
}

function graphSourceWithoutFile(graph: JobGraph, originalFilename: string): { sourceDef: FormatDefinition | undefined; originalFilename: string } {
  const remote = remoteImportPath(normalizeGraphNodes(graph));
  if (remote) {
    return { sourceDef: getFormatByExtension(path.extname(remote).replace(/^\./, '').toLowerCase()), originalFilename: originalFilename || path.basename(remote) || 'remote_file' };
  }
  if (graphHasCapture(graph)) return { sourceDef: getFormatByExtension('html'), originalFilename: originalFilename || 'page.html' };
  return { sourceDef: undefined, originalFilename };
}

function fixedNodeTargetFormat(nodes: ReturnType<typeof normalizeGraphNodes>[string][]): string {
  const convertNodes = nodes.filter((n) => n.op === 'convert');
  const lastConvert = convertNodes[convertNodes.length - 1]?.targetFormat;
  if (lastConvert) return lastConvert;
  const direct = nodes.find((n) => n.op === 'archive.create' || n.op === 'merge')?.targetFormat;
  if (direct) return direct;
  const capture = nodes.find((n) => n.op === 'capture.website');
  if (capture?.targetFormat) return capture.targetFormat;
  const thumb = nodes.find((n) => n.op === 'thumbnail');
  if (thumb) return thumb.targetFormat ?? thumb.options?.thumbnail?.format ?? 'jpg';
  if (nodes.some((n) => n.op === 'metadata')) return 'json';
  if (nodes.some((n) => n.op === 'pdf.split-pages' || n.op === 'media.package')) return 'zip';
  if (nodes.some((n) => typeof n.op === 'string' && PDF_GRAPH_NODE_OPS.has(n.op))) return 'pdf';
  return '';
}

/**
 * The output format of a graph that names none at the top level: the format of its last convert node, else that of its
 * archive.create, merge, thumbnail, PDF/packaging, optimize/watermark, or archive.extract node, else none ('').
 */
function graphTargetFormat(graph: JobGraph, fallbackFormat?: string, filename = ''): string {
  const nodes = Object.values(normalizeGraphNodes(graph));
  const fixed = fixedNodeTargetFormat(nodes);
  if (fixed) return fixed;
  const fallback = resolveGraphFallbackFormat(nodes, fallbackFormat, filename);
  if (nodes.some((n) => n.op === 'optimize' || n.op === 'watermark' || n.op === 'metadata.write')) return fallback;
  if (nodes.some((n) => n.op === 'archive.extract')) return fallback || 'zip';
  return '';
}

/** The graph the scheduler runs; the request's graph is the same document under the job-graph type. */
type SchedulerJobGraph = Parameters<typeof sealGraph>[1];

/** A validated job submission whose conversion unit is reserved. */
interface ReservedSubmission {
  user: User;
  sourceDef: FormatDefinition;
  targetDef: FormatDefinition;
  originalFilename: string;
  fileSize: number;
  options: ConversionOptions;
  graph?: JobGraph;
  tasks?: PipelineTask[];
  /** The graph was submitted as named tasks (`tasks` is an object), so its job answers each task by name. */
  namedTasks: boolean;
  input: SubmittedInput;
  statStorageKey?: StatFn;
  webhookUrl?: string;
  webhookSecret?: string;
  webhookKeyId?: string;
}

/**
 * The units a submission reserves: one for a job, and for a graph what its conversions are charged by the same rule
 * (`graphReservationUnits`), so a graph is admitted only when the caller has a unit for every conversion in it; its settle
 * charges what the conversions produced and refunds the rest.
 */
function unitsToReserve(graph: JobGraph | undefined): number {
  return graph ? graphReservationUnits(normalizeGraphNodes(graph)) : 1;
}

/** The credits a submission reserves: those of the class of its conversion for a job, one for each conversion of a graph (it is charged by class as its nodes end). */
function creditsToReserve(graph: JobGraph | undefined, graphUnits: number, sourceFormat: string, targetFormat: string): number {
  return graph ? graphUnits : baseCredits(sourceFormat, targetFormat);
}

/**
 * Queues a submission whose unit is reserved: as a graph when it has one, else as one conversion job on the queue of its
 * resource class. The graph or the job owns the unit once it is queued, and commits it or gives it back when it ends.
 */
async function queueReserved(submission: ReservedSubmission, unit: ReservedUnit): Promise<NextResponse> {
  const { user, sourceDef, targetDef, originalFilename, fileSize, options, graph } = submission;
  const answered = { sourceFormat: sourceDef.id, targetFormat: targetDef.id, originalFilename };
  const { storageKey, knownBytes, spilledKey } = await storedRequestInput(submission.input, { filename: originalFilename, mimeType: sourceDef.mimeType }, user.id);

  try {
    // A graph (including legacy linear tasks) runs only through the graph scheduler, which
    // enqueues each node; a separate conversion job would run the pipeline a second time.
    if (graph) {
      graph.nodes = storageKey ? withInlineInputStored(normalizeGraphNodes(graph), storageKey) : normalizeGraphNodes(graph);
      const graphId = generateJobId();
      // Sealed before the hand-off, so a secret that cannot be sealed gives the unit back at once.
      const sealedGraph = sealGraph(graphId, graph as unknown as SchedulerJobGraph);
      const graphState = await withGraphInputsHeld(graphId, graph.nodes, () =>
        unit.handOff({
          start: (reservationId) =>
            graphScheduler.initGraph(graphId, sealedGraph, {
              ownerUserId: user.id,
              reservationId,
              webhookUrl: submission.webhookUrl,
              webhookSecret: submission.webhookSecret,
              webhookKeyId: submission.webhookKeyId,
              originalFilename,
              sourceStorageKey: storageKey,
              sourceFormat: sourceDef.id,
              targetFormat: targetDef.id,
              tasks: submission.tasks,
              namedTasks: submission.namedTasks,
            }),
          recover: () => graphScheduler.recoverStart(graphId),
        })
      );
      const nodesResponse = Object.fromEntries(
        Object.entries(graphState.nodes).map(([nid, ns]) => [nid, { status: ns.status, outputs: ns.outputs || [] }])
      );
      return NextResponse.json(
        {
          success: true,
          jobId: graphId,
          status: graphState.status,
          statusUrl: `/api/v1/jobs/${graphId}`,
          createdAt: graphState.createdAt,
          reservationId: graphState.reservationId,
          ...answered,
          graph: redactForOutput(graphState.graph),
          nodes: nodesResponse,
          ...(submission.namedTasks ? namedJobFields(graphState) : {}),
        },
        { status: 202 }
      );
    }

    // Resolve resource class and scheduling priority from the size of the input as the server knows it: the `fileSize` of a JSON body is
    // the client's own figure (absent, or any number), and only stands in when the input cannot be sized.
    const inputBytes = await trustedInputBytes(
      { storageKey, knownStorageSize: knownBytes },
      { stat: submission.statStorageKey ?? ((key) => s3Storage.stat(key)) }
    );
    const routedBytes = inputBytes ?? fileSize;
    const resClass = resolveResourceClass(sourceDef.id, targetDef.id, routedBytes, options);
    // Enqueue conversion job to the appropriate resource-class queue
    const job = await handOffConversionJob(
      unit,
      getQueueForResourceClass(resClass),
      {
        jobId: '',
        originalFilename,
        sourceFormat: sourceDef.id,
        targetFormat: targetDef.id,
        fileSize: routedBytes,
        storageKey,
        options: stripEngineControls(options),
        webhookUrl: submission.webhookUrl,
        webhookSecret: submission.webhookSecret,
        webhookKeyId: submission.webhookKeyId,
        userId: user.id,
        resourceClass: resClass,
      },
      { attempts: 3, backoff: { type: 'exponential', delay: 1000 }, priority: tierToPriority(user.tier) },
      { tier: user.tier, inputBytes }
    );

    return NextResponse.json(
      { success: true, jobId: job.id, status: job.state, statusUrl: `/api/v1/jobs/${job.id}`, createdAt: job.timestamp, reservationId: job.data.reservationId, ...answered },
      { status: 202 }
    );
  } catch (err) {
    if (spilledKey) await deleteResult(s3Storage, spilledKey).catch(() => undefined);
    throw err;
  }
}

export async function GET(req: NextRequest) {
  return withQueueErrors(req.nextUrl?.pathname || '/api/v1/jobs', () => listJobs(req));
}

async function listJobs(req: NextRequest) {
  const instanceUri = req.nextUrl?.pathname || '/api/v1/jobs';
  const auth = await validateApiAccess(req, { requiredUnits: 0, requiredScope: 'convert:read' });
  if (!auth.authorized || !auth.user) {
    return withRateLimitHeaders(
      createProblemDetailsResponse(auth.status ?? 401, auth.error ?? 'Unauthorized', instanceUri, undefined, auth.problemType, authErrorHeaders(auth)),
      auth.rateLimit
    );
  }

  const { searchParams } = new URL(req.url);
  const statusParam = searchParams.get('status');
  const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '50', 10)));

  const validStates: JobStatus[] = ['waiting', 'active', 'completed', 'failed', 'delayed', 'cancelled'];
  const requestedStates = statusParam
    ? (statusParam.split(',').map((s) => s.trim()) as JobStatus[]).filter((s) => validStates.includes(s))
    : validStates;

  // Query indexed jobs and graphs strictly belonging to the authenticated user (Tenant Boundary Isolation)
  const userWork = await listVisibleWork(auth.user.id, requestedStates.length > 0 ? requestedStates : validStates, limit);

  return withRateLimitHeaders(
    NextResponse.json({
      success: true,
      total: userWork.length,
      jobs: userWork.map((work) => {
        if (work.kind === 'graph') {
          const g = work.graph;
          return {
            jobId: g.graphId,
            status: graphJobState(g.status),
            progress: graphProgress(g),
            sourceFormat: g.sourceFormat,
            targetFormat: g.targetFormat,
            originalFilename: g.originalFilename,
            createdAt: g.createdAt,
            processedOn: graphProcessedOn(g),
            finishedOn: g.finishedAt,
            failedReason: g.failedReason === undefined ? undefined : maskServerText(g.failedReason),
            ...(g.namedTasks ? namedJobFields(g) : {}),
          };
        }
        const j = work.job;
        return {
          jobId: j.id,
          status: j.state,
          progress: j.progress,
          sourceFormat: j.data?.sourceFormat,
          targetFormat: j.data?.targetFormat,
          originalFilename: j.data?.originalFilename,
          fileSize: j.data?.fileSize,
          createdAt: j.timestamp,
          processedOn: j.processedOn,
          finishedOn: j.finishedOn,
          failedReason: publicJobFailedReason({
            state: j.state,
            failedReason: j.failedReason,
            failedStatus: j.failedStatus,
            attemptsMade: j.attemptsMade,
          }),
          failedCode: j.failedCode,
          failedStatus: j.failedStatus,
          result: j.returnvalue,
        };
      }),
    }),
    auth.rateLimit
  );
}

