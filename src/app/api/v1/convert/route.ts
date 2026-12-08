import { NextRequest, NextResponse } from 'next/server';
import { admittingNewFiles } from '@/lib/api/storage-full-response';
import { validateApiAccess, authErrorHeaders, creditsUsedUp, reserveConversionUnit, withReservedUnit } from '@/lib/api-keys/guard';
import { baseCredits } from '@/lib/billing/credits';
import type { ReservedUnit } from '@/lib/api-keys/hand-off';
import { conversionRefusalResponse } from '@/lib/api/conversion-refusal-response';
import { malformedOptionsRefusal } from '@/lib/api/used-up-options-check';
import { DOWNLOAD_SECURITY_HEADERS, attachmentContentDisposition } from '@/lib/api/content-disposition';
import { loggingOutcomes, type ConversionTrace } from '@/lib/api/conversion-outcome-log';
import { fileSentAsText, formText, isMultipartBody, readMultipartForm, releaseMultipartForm, type MultipartRead } from '@/lib/api/multipart-body';
import type { User } from '@/lib/auth/types';
import type { QuotaUsage } from '@/lib/api-keys/types';
import { AuthStoreUnavailableError } from '@/lib/auth/store-unavailable';
import { redisKeyStore } from '@/lib/api-keys/redis-key-store';
import { getQueueForResourceClass } from '@/lib/queue/conversion-queue';
import { sanitizeNodeOutputFilename } from '@/lib/queue/graph/node-jobs';
import { handOffConversionJob, trustedInputBytes } from '@/lib/queue/enqueue';
import { resolveResourceClass, tierToPriority } from '@/lib/queue/resource-class';
import { stripEngineControls } from '@/lib/conversions/job-time';
import { conversionDeadlineMs, syncDeadlineMs } from '@/lib/queue/job-deadline';
import { acquireSyncSlot, concurrencyLimitResponse } from '@/lib/queue/concurrency-limit';
import { bindJobLimits } from '@/lib/conversions/job-time';
import { deadlineErrorResponse, runUnderDeadline } from '@/lib/api/sync-deadline';
import { dispatchSyncRouteConversion } from '@/lib/queue/wait-for-job';
import { isQueueOnlyWebMode } from '@/lib/queue/worker-presence';
import { frameMetadataFields, frameMetadataHeaders } from '@/lib/api/frame-headers';
import { engineTraceFields, engineTraceHeaders } from '@/lib/api/engine-trace';
import { conversionWarningsFields, conversionWarningsHeaders } from '@/lib/api/conversion-warnings';
import { droppedStreamsFields, droppedStreamsHeaders } from '@/lib/api/dropped-streams';
import { payloadLimitStatus } from '@/lib/api/payload-limit';
import { getFormatByExtension, unsupportedPairGuidance } from '@/lib/registry';
import { canConvertPair, resolveTaskDrivenTargetDef } from '@/lib/conversions/route-formats';
import { detectUploadedSourceFormat } from '@/lib/uploaded-source-format';
import { ALTO_SNIFF_BYTES, promoteAltoXmlSource } from '@/lib/conversions/ocr-alto-sniff';
import { assertNotSpoofedFile } from '@/lib/security/file-guard';
import { resolveEffectiveWebhook } from '@/lib/security/ssrf';
import { storageProvider } from '@/lib/storage';
import { saveRetainedResult } from '@/lib/storage/retention-service';
import {
  createProblemDetailsResponse,
  createPdfPostprocessResponse,
} from '@/lib/api/problem-details';
import { buildRateLimitHeaders } from '@/lib/api/rate-limit';
import { DATA_URI_MAX_BYTES, SYNC_CONVERSION_MAX_BYTES, withinSingleRequest } from '@/lib/api/file-size-limit';
import { describeStorageError, storageErrorResponse } from '@/lib/api/storage-error-response';
import { pipeStreamToStorageMultipart } from '@/lib/streaming/large-payload-streamer';
import { recordCompletedUpload } from '@/lib/api/completed-upload';
import { validateOrProblem, ConversionOptionsSchema } from '@/lib/api/contracts';
import {
  acquireIdempotency,
  hasExistingIdempotencyRecord,
  IdempotencyContext,
  releaseKey,
  replyUnderKey,
  validateIdempotencyKeyHeader,
} from '@/lib/api/with-idempotency';
import { wantsRawResponse } from '@/lib/api/idempotency';
import { boundedJsonFieldProblem, parseBoundedJsonField } from '@/lib/api/json-body-bounds';
import { deepMergePresetOptions, PresetStoreUnavailableError, resolveConvertPreset } from '@/lib/presets';
import { spoofRefusalProblem, typedFailureProblem } from '@/lib/api/typed-failure-response';
import { resolveEngineChoice } from '@/worker/engine-registry';
import {
  ArchiveEntryCollisionError,
  PdfPostprocessError,
  WorkerOutputMissingError,
  WORKER_OUTPUT_MISSING_DETAIL,
} from '@/lib/types';
import type { FormatDefinition, ConversionOptions } from '@/lib/types';

const ZIP_MIME_TYPE = 'application/zip';

export const dynamic = 'force-dynamic';

const HTTP_BAD_REQUEST = 400;
const HTTP_UNSUPPORTED_MEDIA_TYPE = 415;

/** The fields of the form that are read as text and change the conversion or where its result goes; none of them may be sent as a file. */
const TEXT_FIELDS = ['targetFormat', 'sourceFormat', 'options', 'webhookUrl', 'webhookSecret', 'presetId'] as const;

interface ValidatedConvertInput {
  file: File;
  sourceDef: FormatDefinition;
  targetDef: FormatDefinition;
  options: ConversionOptions;
}

/** A validated request whose conversion unit is reserved, with what its answer needs. */
interface ReservedConversion extends ValidatedConvertInput {
  req: NextRequest;
  user: User;
  webhookUrl?: string;
  webhookSecret?: string;
  webhookKeyId?: string;
  rateLimitHeaders: Record<string, string>;
  instanceUri: string;
  startTime: number;
  reply: (res: NextResponse | Response) => Promise<NextResponse | Response>;
  trace: ConversionTrace;
}

/** What reading a request established before it was accepted or refused: the input's size and the registry's names of its formats. */
type RequestFacts = Pick<ConversionTrace, 'bytes' | 'source' | 'target'>;

type ParsedConvertForm =
  | { facts: RequestFacts; problem: NextResponse; data?: undefined }
  | { facts: RequestFacts; data: ValidatedConvertInput; problem?: undefined };

type PresetFormStep =
  | { ok: true; targetFormat: string; presetOptions?: ConversionOptions; presetSourceFormat?: string }
  | { ok: false; parsed: ParsedConvertForm };

async function resolveConvertFormPreset(
  formData: FormData,
  userId: string,
  instanceUri: string,
  headers: Record<string, string>,
  facts: RequestFacts
): Promise<PresetFormStep> {
  const targetFormatEntry = formData.get('targetFormat');
  const rawTarget = typeof targetFormatEntry === 'string' ? targetFormatEntry.trim() : '';
  const presetIdEntry = formData.get('presetId');
  const presetId = typeof presetIdEntry === 'string' && presetIdEntry.trim() ? presetIdEntry.trim() : undefined;
  if (!presetId) {
    return { ok: true, targetFormat: rawTarget };
  }
  const resolved = await resolveConvertPreset({
    presetId,
    userId,
    callerTargetFormat: rawTarget || undefined,
  });
  if (!resolved.ok) {
    return {
      ok: false,
      parsed: {
        facts,
        problem: createProblemDetailsResponse(resolved.status, resolved.detail, instanceUri, resolved.title, undefined, headers),
      },
    };
  }
  return {
    ok: true,
    targetFormat: resolved.targetFormat,
    presetOptions: resolved.preset.options,
    presetSourceFormat: resolved.preset.sourceFormat,
  };
}

function parseConvertCallerOptions(
  formData: FormData,
  instanceUri: string,
  headers: Record<string, string>,
  facts: RequestFacts
): { ok: true; options: ConversionOptions } | { ok: false; parsed: ParsedConvertForm } {
  const optionsRaw = formData.get('options');
  if (typeof optionsRaw !== 'string' || !optionsRaw.trim()) {
    return { ok: true, options: {} };
  }
  const parsed = parseBoundedJsonField(optionsRaw);
  if (!parsed.ok) {
    return {
      ok: false,
      parsed:
        parsed.kind === 'invalid_json'
          ? { facts, problem: createProblemDetailsResponse(400, 'Invalid JSON string provided in "options" field.', instanceUri, 'Bad Request', undefined, headers) }
          : { facts, problem: boundedJsonFieldProblem('options', parsed.kind, instanceUri, headers) },
    };
  }
  if (!parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    return {
      ok: false,
      parsed: { facts, problem: createProblemDetailsResponse(400, 'The "options" field must be a valid JSON object.', instanceUri, 'Bad Request', undefined, headers) },
    };
  }
  return { ok: true, options: parsed.value as ConversionOptions };
}

/** The validated input of a convert request, or the problem answer for the first thing wrong with it, with the facts read on the way. */
async function parseConvertFormData(
  formData: FormData,
  userId: string,
  instanceUri: string,
  headers: Record<string, string>
): Promise<ParsedConvertForm> {
  const facts: RequestFacts = {};
  const badRequest = (detail: string): ParsedConvertForm => ({
    facts,
    problem: createProblemDetailsResponse(400, detail, instanceUri, 'Bad Request', undefined, headers),
  });
  const file = formData.get('file');

  if (!file || typeof file === 'string' || !(file instanceof Blob)) {
    return badRequest('Missing required "file" or invalid file binary in multipart request.');
  }

  facts.bytes = file.size;
  if (file.size === 0) {
    return badRequest('File payload is empty (0 bytes).');
  }

  const sentAsFile = fileSentAsText(formData, TEXT_FIELDS);
  if (sentAsFile) return badRequest(`The "${sentAsFile}" field must be text, not a file.`);

  const presetStep = await resolveConvertFormPreset(formData, userId, instanceUri, headers, facts);
  if (!presetStep.ok) return presetStep.parsed;
  const { targetFormat, presetOptions, presetSourceFormat } = presetStep;

  if (!targetFormat) {
    return badRequest('Missing required "targetFormat" parameter.');
  }

  const sourceFormatParam = formData.get('sourceFormat');
  const explicitSource = typeof sourceFormatParam === 'string' && sourceFormatParam.trim() ? sourceFormatParam.trim() : undefined;
  const safeFilename = sanitizeNodeOutputFilename((file as File).name, 'upload');
  let sourceDef = detectUploadedSourceFormat(safeFilename, explicitSource);
  if (!explicitSource && sourceDef?.id === 'xml') {
    const prefix = new Uint8Array(await file.slice(0, ALTO_SNIFF_BYTES).arrayBuffer());
    sourceDef = promoteAltoXmlSource(sourceDef, undefined, targetFormat, prefix);
  }

  if (!sourceDef) {
    return badRequest(`Could not identify source format for file "${safeFilename}".`);
  }
  facts.source = sourceDef.id;

  if (presetSourceFormat && sourceDef.id !== presetSourceFormat) {
    return badRequest(`Source format "${sourceDef.id}" does not match preset source format "${presetSourceFormat}".`);
  }

  const callerOptsStep = parseConvertCallerOptions(formData, instanceUri, headers, facts);
  if (!callerOptsStep.ok) return callerOptsStep.parsed;

  const options = presetOptions ? deepMergePresetOptions(presetOptions, callerOptsStep.options) : callerOptsStep.options;

  const tgt = targetFormat.toLowerCase().replace(/^\./, '').trim();
  const targetDef = getFormatByExtension(tgt) ?? resolveTaskDrivenTargetDef(tgt, options);
  if (!targetDef) {
    return badRequest(`Unsupported target format "${targetFormat}".`);
  }
  facts.target = targetDef.id;

  if (!sourceDef.targetFormats.includes(tgt) && !canConvertPair(sourceDef.id, targetDef.id, options)) {
    return badRequest(
      `Conversion from ${sourceDef.id.toUpperCase()} to ${targetDef.id.toUpperCase()} is not currently supported.${unsupportedPairGuidance(sourceDef, targetDef.id)}`
    );
  }

  return { facts, data: { file: file as File, sourceDef, targetDef, options } };
}

interface ConvertAdmissionOptions {
  req: NextRequest;
  user: User;
  instanceUri: string;
  state: ConvertAdmissionState;
}

interface ConvertAdmissionState {
  idempotencyCtx?: IdempotencyContext;
  rateLimitHeaders: Record<string, string>;
  releaseSlot?: () => void;
}

type ConvertAdmissionResult =
  | { response: NextResponse | Response; body?: undefined }
  | { body: MultipartRead; response?: undefined };

function unsupportedMediaTypeResponse(instanceUri: string, rateLimitHeaders: Record<string, string>): NextResponse {
  return createProblemDetailsResponse(
    HTTP_UNSUPPORTED_MEDIA_TYPE,
    'The request body must be multipart/form-data.',
    instanceUri,
    undefined,
    undefined,
    rateLimitHeaders
  );
}

function quotaExhaustedResponse(user: User, quota: QuotaUsage, instanceUri: string): NextResponse {
  return conversionRefusalResponse(creditsUsedUp(user, quota, 1), instanceUri);
}

/**
 * The answer before the body for a caller whose credits are used up: the 400 for options that are not JSON, which never needed a
 * credit and is read only from a small body of declared length (entry 477), else the 429 with nothing of the body read.
 */
async function usedUpResponse(options: ConvertAdmissionOptions & { quota: QuotaUsage }): Promise<NextResponse> {
  const { req, user, instanceUri, state, quota } = options;
  const malformed = await malformedOptionsRefusal(
    req,
    instanceUri,
    (detail) => createProblemDetailsResponse(HTTP_BAD_REQUEST, detail, instanceUri, undefined, undefined, state.rateLimitHeaders, undefined, { code: 'invalid_options' }),
    state.rateLimitHeaders
  );
  return malformed ?? quotaExhaustedResponse(user, quota, instanceUri);
}

/** Handles an `Idempotency-Key` with a prior record, preserving 200/409/422 replay before quota or slot gates. */
async function admitExistingIdempotentConvert(
  options: ConvertAdmissionOptions & { rawIdempotencyKey: string; quota: QuotaUsage }
): Promise<ConvertAdmissionResult> {
  const { req, user, instanceUri, state, rawIdempotencyKey, quota } = options;
  const { rateLimitHeaders } = state;

  if (!isMultipartBody(req)) {
    const precheck = await acquireIdempotency(req, user.id, rawIdempotencyKey, instanceUri, { parsedBody: {} });
    if (precheck.response) return { response: precheck.response };
    state.idempotencyCtx = precheck.context;
    const refusal =
      quota.remaining <= 0
        ? quotaExhaustedResponse(user, quota, instanceUri)
        : unsupportedMediaTypeResponse(instanceUri, rateLimitHeaders);
    return { response: await replyUnderKey(precheck.context, refusal, instanceUri) };
  }

  const body = await readMultipartForm(req);
  const precheck = await acquireIdempotency(req, user.id, rawIdempotencyKey, instanceUri, {
    multipartForm: body.malformed ? null : body.form,
  });
  if (precheck.response) return { response: precheck.response };

  state.idempotencyCtx = precheck.context;
  if (quota.remaining <= 0) {
    return { response: await replyUnderKey(precheck.context, quotaExhaustedResponse(user, quota, instanceUri), instanceUri) };
  }

  const slot = await acquireSyncSlot(user.id, user.tier);
  if (!slot.granted) {
    await releaseKey(precheck.context, instanceUri);
    state.idempotencyCtx = undefined;
    return { response: concurrencyLimitResponse(slot.limit, instanceUri, rateLimitHeaders) };
  }
  state.releaseSlot = slot.release;
  return { body };
}

/** Admits a fresh conversion request by checking quota, multipart Content-Type, and sync slots before reading the body. */
async function admitFreshConvert(
  options: ConvertAdmissionOptions & { rawIdempotencyKey: string | null; quota: QuotaUsage }
): Promise<ConvertAdmissionResult> {
  const { req, user, instanceUri, state, rawIdempotencyKey, quota } = options;
  const { rateLimitHeaders } = state;

  if (quota.remaining <= 0) {
    return { response: await usedUpResponse(options) };
  }

  if (!isMultipartBody(req)) {
    if (rawIdempotencyKey === null) {
      return { response: unsupportedMediaTypeResponse(instanceUri, rateLimitHeaders) };
    }
    const precheck = await acquireIdempotency(req, user.id, rawIdempotencyKey, instanceUri, { parsedBody: {} });
    if (precheck.response) return { response: precheck.response };
    state.idempotencyCtx = precheck.context;
    return { response: await replyUnderKey(precheck.context, unsupportedMediaTypeResponse(instanceUri, rateLimitHeaders), instanceUri) };
  }

  const slot = await acquireSyncSlot(user.id, user.tier);
  if (!slot.granted) {
    return { response: concurrencyLimitResponse(slot.limit, instanceUri, rateLimitHeaders) };
  }
  state.releaseSlot = slot.release;

  const body = await readMultipartForm(req);
  if (rawIdempotencyKey !== null) {
    const precheck = await acquireIdempotency(req, user.id, rawIdempotencyKey, instanceUri, {
      multipartForm: body.malformed ? null : body.form,
    });
    if (precheck.response) return { response: precheck.response };
    state.idempotencyCtx = precheck.context;
  }
  return { body };
}

/** Validates key syntax, runs pre-body resource gates unless replaying an existing record, and parses multipart at most once. */
async function admitConvertRequest(options: ConvertAdmissionOptions): Promise<ConvertAdmissionResult> {
  const { req, user, instanceUri, state } = options;
  const rawIdempotencyKey = req.headers.get('idempotency-key');
  if (rawIdempotencyKey !== null) {
    const invalidKeyResponse = validateIdempotencyKeyHeader(rawIdempotencyKey, instanceUri);
    if (invalidKeyResponse) return { response: invalidKeyResponse };
  }

  const quota = await redisKeyStore.getQuotaUsage(user.id);
  state.rateLimitHeaders = buildRateLimitHeaders(quota);

  if (rawIdempotencyKey !== null && (await hasExistingIdempotencyRecord(user.id, instanceUri, rawIdempotencyKey))) {
    return admitExistingIdempotentConvert({ ...options, rawIdempotencyKey, quota });
  }
  return admitFreshConvert({ ...options, rawIdempotencyKey, quota });
}

function errorResponseForConvert(err: unknown, instanceUri: string, rateLimitHeaders: Record<string, string>): NextResponse {
  if (err instanceof PresetStoreUnavailableError) {
    return createProblemDetailsResponse(503, err.message, instanceUri, 'Service Unavailable', undefined, rateLimitHeaders);
  }
  const deadlineProblem = deadlineErrorResponse(err, instanceUri, rateLimitHeaders);
  if (deadlineProblem) return deadlineProblem;
  if (err instanceof PdfPostprocessError) {
    return createPdfPostprocessResponse(err, instanceUri, rateLimitHeaders);
  }
  const storageProblem = storageErrorResponse(err, instanceUri, rateLimitHeaders);
  if (storageProblem) return storageProblem;
  if (err instanceof ArchiveEntryCollisionError) {
    return createProblemDetailsResponse(
      err.status,
      err.message,
      instanceUri,
      'Archive Entry Collision',
      undefined,
      rateLimitHeaders,
      undefined,
      { code: err.refusalCode }
    );
  }
  const limitStatus = payloadLimitStatus(err);
  if (limitStatus !== null) {
    // A stream decodes past a size limit, an image declares more pixels than allowed, or a WOFF2 passes the codec limits: 413.
    return createProblemDetailsResponse(limitStatus, err instanceof Error ? err.message : String(err), instanceUri, undefined, undefined, rateLimitHeaders);
  }
  if (err instanceof WorkerOutputMissingError) {
    // A server fault, not a verdict on the input: answer 500 without the worker's file name; the outcome line carries the error.
    return createProblemDetailsResponse(
      err.status,
      WORKER_OUTPUT_MISSING_DETAIL,
      instanceUri,
      'Internal Server Error',
      undefined,
      rateLimitHeaders
    );
  }
  return typedFailureProblem(err, instanceUri, rateLimitHeaders);
}

export const POST = withinSingleRequest(admittingNewFiles(loggingOutcomes('v1/convert', async function POST(req: NextRequest, trace: ConversionTrace) {
  const startTime = Date.now();
  const instanceUri = req.nextUrl?.pathname || '/api/v1/convert';

  // 1. Guard check: Authenticate and enforce 'convert:write' scope
  const auth = await validateApiAccess(req, { requiredUnits: 0, requiredScope: 'convert:write' });
  if (!auth.authorized || !auth.user) {
    // The guard only rejects with 429 here for the per-key burst limit (requiredUnits is 0), so the
    // daily-quota headers report the real remaining quota and the burst Retry-After takes precedence.
    let headers = authErrorHeaders(auth);
    if (auth.user) {
      try {
        const userQuota = await redisKeyStore.getQuotaUsage(auth.user.id);
        headers = { ...buildRateLimitHeaders(userQuota), ...headers };
      } catch (quotaError) {
        // The quota headers are a courtesy: the guard's rejection stands without them.
        console.error('[v1/convert] Quota headers left out of a rejection, the quota lookup failed:', quotaError);
      }
    }
    return createProblemDetailsResponse(
      auth.status ?? 401,
      auth.error ?? 'Unauthorized',
      instanceUri,
      undefined,
      auth.problemType,
      headers
    );
  }

  // At most five conversions in flight (queued plus running) for an anonymous or free caller. The slot is held until
  // the request ends; an asynchronous handoff stays counted through the job it queues.
  const state: ConvertAdmissionState = { rateLimitHeaders: {} };
  try {
    const admission = await admitConvertRequest({ req, user: auth.user, instanceUri, state });
    if (admission.response) return admission.response;

    const { body } = admission;
    const { idempotencyCtx, rateLimitHeaders } = state;
    // Only a success is kept under the key, and the answer stands whatever the idempotency store does: a store failure after
    // a conversion was charged must not turn its success into an error the client would retry, and pay for again.
    const reply = (res: NextResponse | Response) => replyUnderKey(idempotencyCtx, res, instanceUri);

    if (body.malformed) {
      trace.cause = body.malformed;
      return reply(createProblemDetailsResponse(HTTP_BAD_REQUEST, 'The request body is not well-formed multipart/form-data.', instanceUri, undefined, undefined, rateLimitHeaders));
    }
    const formData = body.form;
    const validation = await parseConvertFormData(formData, auth.user.id, instanceUri, rateLimitHeaders);
    Object.assign(trace, validation.facts);
    if (!validation.data) return reply(validation.problem);

    const { file, sourceDef, targetDef, options } = validation.data;

    // Validate conversion options against SSOT JSON Schema contract BEFORE reserving quota
    if (options && Object.keys(options).length > 0) {
      const optionsValidation = validateOrProblem(ConversionOptionsSchema, options, instanceUri);
      if (!optionsValidation.ok) {
        return reply(optionsValidation.response as NextResponse);
      }
    }

    // An engine the pair does not list, or a version that is not installed, is refused before anything is reserved.
    await resolveEngineChoice(sourceDef.id, targetDef.id, options, { checkLocalInstall: !isQueueOnlyWebMode() });

    trace.keepPrivate(sanitizeNodeOutputFilename(file.name, 'upload'), options);

    const webhookUrlParam = formText(formData, 'webhookUrl')?.trim() || undefined;
    const webhookSecretParam = formText(formData, 'webhookSecret')?.trim() || undefined;
    const resolvedWebhook = resolveEffectiveWebhook(
      webhookUrlParam,
      webhookSecretParam,
      auth.apiKey?.webhookUrl,
      auth.apiKey?.webhookSecret,
      auth.apiKey?.id
    );
    if (resolvedWebhook.error) {
      return reply(createProblemDetailsResponse(
        400,
        resolvedWebhook.error,
        instanceUri,
        'Bad Request',
        undefined,
        rateLimitHeaders
      ));
    }
    const { webhookUrl: effectiveWebhookUrl, webhookSecret: effectiveWebhookSecret, webhookKeyId } = resolvedWebhook;

    // Phase 1: Atomically reserve quota unit BEFORE CPU-intensive conversion
    const unit = await reserveConversionUnit(auth.user, baseCredits(sourceDef.id, targetDef.id));
    if (!unit.reserved) return reply(conversionRefusalResponse(unit.refusal, instanceUri));

    const conversion: ReservedConversion = {
      req,
      user: auth.user,
      file,
      sourceDef,
      targetDef,
      options,
      webhookUrl: effectiveWebhookUrl,
      webhookSecret: effectiveWebhookSecret,
      webhookKeyId,
      rateLimitHeaders,
      instanceUri,
      startTime,
      reply,
      trace,
    };
    return await withReservedUnit(unit.reservationId, (reserved) => convertReserved(conversion, reserved));
  } catch (err: unknown) {
    trace.cause = err;
    await releaseKey(state.idempotencyCtx, instanceUri);
    if (err instanceof AuthStoreUnavailableError) throw err;
    return errorResponseForConvert(err, instanceUri, state.rateLimitHeaders);
  } finally {
    state.releaseSlot?.();
    await releaseMultipartForm(req);
  }
})));

/** Hands a large or `respond-async` conversion to the queue: its job owns the unit once queued, and commits it or gives it back. */
async function queueReserved(c: ReservedConversion, unit: ReservedUnit): Promise<NextResponse | Response> {
  const { file, sourceDef, targetDef, options, user, rateLimitHeaders, instanceUri, reply, trace } = c;
  const safeFilename = sanitizeNodeOutputFilename(file.name, 'upload');
  // Asynchronous zero-heap streaming handoff: pipe stream directly to storage multipart upload
  let uploadedStorageKey: string;
  try {
    const streamResult = await pipeStreamToStorageMultipart(file.stream(), {
      filename: safeFilename,
      mimeType: file.type || 'application/octet-stream',
      expectedTotalSize: file.size,
      sourceExtension: sourceDef.extension,
      storage: storageProvider,
      ownerUserId: user.id,
    });
    uploadedStorageKey = streamResult.storageKey;
  } catch (err: unknown) {
    trace.cause = err;
    const storageProblem = describeStorageError(err);
    if (storageProblem) {
      return reply(createProblemDetailsResponse(
        storageProblem.status,
        storageProblem.detail,
        instanceUri,
        storageProblem.title,
        undefined,
        { ...rateLimitHeaders, ...storageProblem.headers }
      ));
    }
    return reply(createProblemDetailsResponse(
      400,
      (err instanceof Error && err.message) || 'File upload or validation failed.',
      instanceUri,
      'Bad Request',
      undefined,
      rateLimitHeaders
    ));
  }

  const unrecorded = await recordCompletedUpload(storageProvider, uploadedStorageKey, instanceUri, { jobInput: true });
  if (unrecorded) return reply(unrecorded);

  const inputBytes = await trustedInputBytes({ storageKey: uploadedStorageKey }, storageProvider);
  const routedBytes = inputBytes ?? file.size;
  const cleanOptions = stripEngineControls(options);
  const resClass = resolveResourceClass(sourceDef.id, targetDef.id, routedBytes, cleanOptions);
  const targetQueue = getQueueForResourceClass(resClass);

  const job = await handOffConversionJob(
    unit,
    targetQueue,
    {
      jobId: '',
      originalFilename: safeFilename,
      sourceFormat: sourceDef.id,
      targetFormat: targetDef.id,
      fileSize: file.size,
      storageKey: uploadedStorageKey,
      options: cleanOptions,
      webhookUrl: c.webhookUrl,
      webhookSecret: c.webhookSecret,
      webhookKeyId: c.webhookKeyId,
      userId: user.id,
      resourceClass: resClass,
    },
    {
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
      priority: tierToPriority(user.tier),
    },
    { tier: user.tier, inputBytes }
  );

  return reply(NextResponse.json(
    {
      success: true,
      status: 'accepted',
      jobId: job.id,
      statusUrl: `/api/v1/jobs/${job.id}`,
      location: `/api/v1/jobs/${job.id}`,
      message: 'Conversion job accepted for asynchronous processing.',
      sourceFormat: sourceDef.id,
      targetFormat: targetDef.id,
      originalFilename: safeFilename,
      fileSize: file.size,
      createdAt: job.timestamp,
    },
    {
      status: 202,
      headers: {
        Location: `/api/v1/jobs/${job.id}`,
        'Preference-Applied': 'respond-async',
        ...rateLimitHeaders,
      },
    }
  ));
}

/**
 * Converts a request whose unit is reserved. A synchronous conversion is charged once its result is stored, recorded and
 * its answer built, the last step that can fail, so no error answers a charged conversion.
 */
async function convertReserved(c: ReservedConversion, unit: ReservedUnit): Promise<NextResponse | Response> {
  const { req, user, file, sourceDef, targetDef, options, rateLimitHeaders, instanceUri, startTime, reply, trace } = c;
  const safeFilename = sanitizeNodeOutputFilename(file.name, 'upload');

  const preferHeader = req.headers.get('prefer') || '';
  const isPreferAsync = preferHeader.toLowerCase().includes('respond-async');
  if (isPreferAsync || file.size > SYNC_CONVERSION_MAX_BYTES) return queueReserved(c, unit);

  const inputBuffer = Buffer.from(await file.arrayBuffer());

  // Fail-closed verification against spoofed file extensions using initial-byte MIME magic sniffing
  try {
    assertNotSpoofedFile(inputBuffer, sourceDef.extension, safeFilename);
  } catch (err: unknown) {
    trace.cause = err;
    return reply(
      spoofRefusalProblem(err, instanceUri, rateLimitHeaders) ??
        createProblemDetailsResponse(400, (err instanceof Error && err.message) || 'File spoofing detected.', instanceUri, undefined, undefined, rateLimitHeaders, undefined, { code: 'spoofed_file' })
    );
  }

  // Convert through the shared dispatcher (native engines first, in-process where valid)
  const deadlineMs = syncDeadlineMs(
    conversionDeadlineMs({
      tier: user.tier,
      sourceFormat: sourceDef.id,
      targetFormat: targetDef.id,
      inputBytes: inputBuffer.length,
    })
  );
  const conversionStartedAt = Date.now();
  const conversionResult = await runUnderDeadline(req, deadlineMs, (limits) =>
    dispatchSyncRouteConversion({
      inputBuffer,
      sourceFormat: sourceDef.id,
      targetFormat: targetDef.id,
      options: bindJobLimits(options, limits),
      originalFilename: safeFilename,
      userId: user.id,
      tier: user.tier,
    })
  );

  const durationMs = Date.now() - startTime;
  const processingMs = Date.now() - conversionStartedAt;
  const outputBuffer = conversionResult.buffer;

  // Store the result before the quota unit is committed: a storage outage fails the request and
  // rolls the reservation back, so the user is not charged for a result they cannot download.
  const baseName = safeFilename.replace(/\.[^/.]+$/, '');
  // Multi-page results (one image per page) come back as a ZIP whatever the requested target is.
  const outExtension = conversionResult.mimeType === ZIP_MIME_TYPE ? 'zip' : targetDef.extension || targetDef.id;
  // The name is the caller's: one path leaf, so that it cannot place the stored result outside its own key prefix.
  const outFileName = sanitizeNodeOutputFilename(`${baseName}.${outExtension}`, `output.${outExtension}`);
  const storageKey = `conversions/${user.id}/${Date.now()}_${outFileName}`;
  await saveRetainedResult(storageProvider, storageKey, outputBuffer, conversionResult.mimeType, outFileName);

  // Record in user's file conversion history
  const stored = { storageKey, downloadUrl: `/api/storage/file/${encodeURIComponent(storageKey)}` };

  const userFile = await redisKeyStore.recordUserFile({
    userId: user.id,
    fileName: outFileName,
    fromFormat: sourceDef.id,
    toFormat: targetDef.id,
    size: outputBuffer.length,
    ...stored,
  });

  const answer = answerOfConversion(req, {
    conversionResult,
    outFileName,
    durationMs,
    fileId: userFile.id,
    expiresAt: userFile.expiresAt,
    downloadUrl: stored.downloadUrl,
    sourceFormat: sourceDef.id,
    targetFormat: targetDef.id,
    rateLimitHeaders,
  });
  // 3. Phase 2: Commit reserved quota unit upon SUCCESSFUL conversion; `reply` answers whatever the idempotency store does.
  await unit.commit({ from: sourceDef.id, to: targetDef.id, base: baseCredits(sourceDef.id, targetDef.id), processingMs });
  return reply(answer);
}

interface ConversionAnswer {
  conversionResult: Awaited<ReturnType<typeof dispatchSyncRouteConversion>>;
  outFileName: string;
  durationMs: number;
  fileId: string;
  expiresAt?: number;
  downloadUrl: string;
  sourceFormat: string;
  targetFormat: string;
  rateLimitHeaders: Record<string, string>;
}

/** The answer of a finished synchronous conversion: the raw bytes when asked for, else JSON with a data URI for a small result. */
function answerOfConversion(req: NextRequest, a: ConversionAnswer): NextResponse {
  const { conversionResult, rateLimitHeaders } = a;
  const outputBuffer = conversionResult.buffer;
  // Check if raw binary is requested (Zero-Heap: skip base64 serialization completely)
  const wantsRaw = wantsRawResponse(req);
  if (wantsRaw) {
    return new NextResponse(new Uint8Array(outputBuffer), {
      status: 200,
      headers: {
        'Content-Type': conversionResult.mimeType,
        ...DOWNLOAD_SECURITY_HEADERS,
        'Content-Disposition': attachmentContentDisposition(a.outFileName),
        'X-Conversion-Time-Ms': a.durationMs.toString(),
        'X-File-Id': a.fileId,
        ...frameMetadataHeaders(conversionResult),
        ...engineTraceHeaders(conversionResult),
        ...droppedStreamsHeaders(conversionResult),
        ...conversionWarningsHeaders(conversionResult),
        ...rateLimitHeaders,
      },
    });
  }

  const dataUri =
    outputBuffer.length <= DATA_URI_MAX_BYTES ? `data:${conversionResult.mimeType};base64,${outputBuffer.toString('base64')}` : undefined;

  return NextResponse.json(
    {
      success: true,
      fileId: a.fileId,
      fileName: a.outFileName,
      sourceFormat: a.sourceFormat,
      targetFormat: a.targetFormat,
      mimeType: conversionResult.mimeType,
      size: outputBuffer.length,
      durationMs: a.durationMs,
      dataUri,
      downloadUrl: a.downloadUrl,
      expiresAt: a.expiresAt,
      ...frameMetadataFields(conversionResult),
      ...engineTraceFields(conversionResult),
      ...droppedStreamsFields(conversionResult),
      ...conversionWarningsFields(conversionResult),
    },
    {
      status: 200,
      headers: rateLimitHeaders,
    }
  );
}
