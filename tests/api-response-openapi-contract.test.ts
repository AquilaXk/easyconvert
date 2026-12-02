import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getOpenApi } from '../src/app/api/openapi.json/route';
import { GET as getHealth } from '../src/app/api/health/route';
import { GET as getHealthLive } from '../src/app/api/health/live/route';
import { GET as getFormats } from '../src/app/api/formats/route';
import { GET as getOcrLanguages } from '../src/app/api/v1/ocr/languages/route';
import { POST as postWebConvert } from '../src/app/api/convert/route';
import { POST as postV1Convert } from '../src/app/api/v1/convert/route';
import { GET as getV1Jobs, POST as postV1Jobs } from '../src/app/api/v1/jobs/route';
import { DELETE as deleteV1JobById, GET as getV1JobById } from '../src/app/api/v1/jobs/[id]/route';
import { GET as getV1Credentials } from '../src/app/api/v1/storage/credentials/route';
import { POST as postV1WebhookRotate } from '../src/app/api/v1/webhooks/secrets/rotate/route';
import { redisKeyStore } from '../src/lib/api-keys/redis-key-store';
import { userStore } from '../src/lib/auth/user-store';
import { SERVER_ONLY_KEYWORD } from '../src/lib/api/contracts/server-only-options';

interface OpenApiDocument {
  openapi: string;
  components?: { schemas?: Record<string, Record<string, unknown>> };
  paths: Record<
    string,
    Record<
      string,
      {
        responses: Record<
          string,
          {
            content?: Record<string, { schema?: Record<string, unknown> }>;
          }
        >;
      }
    >
  >;
}

const SPEC_URI = 'https://easyconvert.local/openapi-runtime-contract.json';

function buildOpenApiValidator(spec: OpenApiDocument): Ajv2020 {
  const validator = new Ajv2020({
    strict: false,
    allErrors: true,
    coerceTypes: false,
  });
  addFormats(validator);
  validator.addKeyword('x-easyconvert-status');
  validator.addKeyword(SERVER_ONLY_KEYWORD);
  validator.addSchema({ ...spec, $id: SPEC_URI });
  return validator;
}

/** Rewrites internal `#/...` JSON pointers to point at the registered root OpenAPI document URI. */
function qualifyInternalRefs(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(qualifyInternalRefs);
  if (node === null || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === '$ref' && typeof value === 'string' && value.startsWith('#/')) {
      out[key] = `${SPEC_URI}${value}`;
    } else {
      out[key] = qualifyInternalRefs(value);
    }
  }
  return out;
}

function validateAgainstOpenApiResponse(
  validator: Ajv2020,
  spec: OpenApiDocument,
  routePath: string,
  method: 'get' | 'post' | 'delete',
  status: number,
  mediaType: string,
  payload: unknown
): { valid: boolean; errors: string[] } {
  const op = spec.paths[routePath]?.[method];
  if (!op) throw new Error(`Missing OpenAPI operation: ${method.toUpperCase()} ${routePath}`);
  const responseSpec = op.responses[String(status)];
  if (!responseSpec) throw new Error(`Missing OpenAPI response ${status} on ${method.toUpperCase()} ${routePath}`);
  const schema = responseSpec.content?.[mediaType]?.schema;
  if (!schema) throw new Error(`Missing OpenAPI media schema ${mediaType} for ${status} on ${method.toUpperCase()} ${routePath}`);

  const validate = validator.compile(qualifyInternalRefs(schema) as Record<string, unknown>);
  const valid = Boolean(validate(payload));
  const errors = (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? e.keyword}`);
  return { valid, errors };
}

describe('Live API response contract validation against OpenAPI 3.1 schemas', () => {
  let spec: OpenApiDocument;
  let validator: Ajv2020;
  let apiKey: string;
  let savedRedis: ReturnType<typeof redisKeyStore.getRedisClient>;
  let savedUserRedis: ReturnType<typeof userStore.getRedisClient>;

  beforeEach(async () => {
    savedRedis = redisKeyStore.getRedisClient();
    savedUserRedis = userStore.getRedisClient();
    redisKeyStore.setRedisClient(null);
    redisKeyStore.resetStore();
    userStore.setRedisClient(null);
    userStore.resetStore();
    vi.stubEnv('TRUSTED_PROXIES', '127.0.0.1/32');

    const res = await getOpenApi();
    expect(res.status).toBe(200);
    spec = (await res.json()) as OpenApiDocument;
    validator = buildOpenApiValidator(spec);

    const user = await userStore.createUser({
      email: `contract-${Date.now()}-${Math.random()}@example.test`,
      name: 'Contract Test User',
      tier: 'free',
      emailVerified: true,
    });
    const created = await redisKeyStore.generateApiKey(user.id, 'contract-key', {
      scopes: ['convert:read', 'convert:write', 'storage:download'],
    });
    apiKey = created.secretKey;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    redisKeyStore.setRedisClient(savedRedis);
    userStore.setRedisClient(savedUserRedis);
  });

  it('rejects broken payloads in validator self-check (reverse verification)', () => {
    const validProblem = {
      type: 'https://convert.aquilaxk.site/api-docs/errors#bad-request',
      title: 'Bad Request',
      status: 400,
      detail: 'Missing file.',
      instance: '/api/v1/convert',
    };
    const ok = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/convert',
      'post',
      400,
      'application/problem+json',
      validProblem
    );
    expect(ok.valid, ok.errors.join('; ')).toBe(true);

    // Removing a required RFC 7807 field or mutating status to a string must fail validation.
    const missingTitle = { type: validProblem.type, status: 400, detail: 'Missing title' };
    const failedMissing = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/convert',
      'post',
      400,
      'application/problem+json',
      missingTitle
    );
    expect(failedMissing.valid).toBe(false);

    const wrongStatusType = { ...validProblem, status: '400' };
    const failedType = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/convert',
      'post',
      400,
      'application/problem+json',
      wrongStatusType
    );
    expect(failedType.valid).toBe(false);
  });

  it('validates live health, formats, and OCR languages JSON responses against OpenAPI 3.1', async () => {
    const healthRes = await getHealth(new NextRequest('http://127.0.0.1/api/health'));
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('content-type')).toContain('application/json');
    const healthVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/health',
      'get',
      200,
      'application/json',
      await healthRes.json()
    );
    expect(healthVerdict.valid, healthVerdict.errors.join('; ')).toBe(true);

    const liveRes = getHealthLive();
    expect(liveRes.status).toBe(200);
    const liveVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/health/live',
      'get',
      200,
      'application/json',
      await liveRes.json()
    );
    expect(liveVerdict.valid, liveVerdict.errors.join('; ')).toBe(true);

    const formatsRes = await getFormats(new NextRequest('http://127.0.0.1/api/formats'));
    expect(formatsRes.status).toBe(200);
    const formatsVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/formats',
      'get',
      200,
      'application/json',
      await formatsRes.json()
    );
    expect(formatsVerdict.valid, formatsVerdict.errors.join('; ')).toBe(true);

    const ocrUnauthRes = await getOcrLanguages(new NextRequest('http://127.0.0.1/api/v1/ocr/languages'));
    expect(ocrUnauthRes.status).toBe(401);
    const ocrUnauthVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/ocr/languages',
      'get',
      401,
      'application/problem+json',
      await ocrUnauthRes.json()
    );
    expect(ocrUnauthVerdict.valid, ocrUnauthVerdict.errors.join('; ')).toBe(true);

    const ocrRes = await getOcrLanguages(
      new NextRequest('http://127.0.0.1/api/v1/ocr/languages', {
        headers: { authorization: `Bearer ${apiKey}` },
      })
    );
    expect(ocrRes.status).toBe(200);
    const ocrVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/ocr/languages',
      'get',
      200,
      'application/json',
      await ocrRes.json()
    );
    expect(ocrVerdict.valid, ocrVerdict.errors.join('; ')).toBe(true);
  });

  it('validates live /api/convert and /api/v1/convert success and RFC 7807 error responses', async () => {
    // 1. /api/convert 400 invalid options
    const badOptsForm = new FormData();
    badOptsForm.append('file', new File(['a,b\n1,2\n'], 'data.csv', { type: 'text/csv' }));
    badOptsForm.append('targetFormat', 'json');
    badOptsForm.append('options', '{not-json');
    const badOptsRes = await postWebConvert(
      new NextRequest('http://127.0.0.1/api/convert', {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.10' },
        body: badOptsForm,
      })
    );
    expect(badOptsRes.status).toBe(400);
    expect(badOptsRes.headers.get('content-type')).toContain('application/json');
    const badOptsVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/convert',
      'post',
      400,
      'application/json',
      await badOptsRes.json()
    );
    expect(badOptsVerdict.valid, badOptsVerdict.errors.join('; ')).toBe(true);

    // 1b. /api/v1/convert 400 invalid options (RFC 7807 application/problem+json)
    const badV1OptsForm = new FormData();
    badV1OptsForm.append('file', new File(['a,b\n1,2\n'], 'data.csv', { type: 'text/csv' }));
    badV1OptsForm.append('targetFormat', 'json');
    badV1OptsForm.append('options', '{not-json');
    const badV1OptsRes = await postV1Convert(
      new NextRequest('http://127.0.0.1/api/v1/convert', {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}` },
        body: badV1OptsForm,
      })
    );
    expect(badV1OptsRes.status).toBe(400);
    expect(badV1OptsRes.headers.get('content-type')).toContain('application/problem+json');
    const badV1OptsVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/convert',
      'post',
      400,
      'application/problem+json',
      await badV1OptsRes.json()
    );
    expect(badV1OptsVerdict.valid, badV1OptsVerdict.errors.join('; ')).toBe(true);

    // 2. /api/v1/convert 401 unauthenticated
    const unauthForm = new FormData();
    unauthForm.append('file', new File(['a,b\n1,2\n'], 'data.csv', { type: 'text/csv' }));
    unauthForm.append('targetFormat', 'json');
    const unauthRes = await postV1Convert(
      new NextRequest('http://127.0.0.1/api/v1/convert', { method: 'POST', body: unauthForm })
    );
    expect(unauthRes.status).toBe(401);
    const unauthVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/convert',
      'post',
      401,
      'application/problem+json',
      await unauthRes.json()
    );
    expect(unauthVerdict.valid, unauthVerdict.errors.join('; ')).toBe(true);

    // 3. /api/v1/convert 200 synchronous JSON conversion response
    const validForm = new FormData();
    validForm.append('file', new File(['name,score\nAlice,100\n'], 'scores.csv', { type: 'text/csv' }));
    validForm.append('targetFormat', 'json');
    const okRes = await postV1Convert(
      new NextRequest('http://127.0.0.1/api/v1/convert', {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}` },
        body: validForm,
      })
    );
    expect(okRes.status).toBe(200);
    const okVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/convert',
      'post',
      200,
      'application/json',
      await okRes.json()
    );
    expect(okVerdict.valid, okVerdict.errors.join('; ')).toBe(true);
  });

  it('validates live /api/v1/jobs, /api/v1/jobs/{id}, credentials, and webhook rotation responses', async () => {
    // Unauthenticated 401 across protected v1 routes
    const unauthJobs = await getV1Jobs(new NextRequest('http://127.0.0.1/api/v1/jobs'));
    expect(unauthJobs.status).toBe(401);
    const unauthJobsVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/jobs',
      'get',
      401,
      'application/problem+json',
      await unauthJobs.json()
    );
    expect(unauthJobsVerdict.valid, unauthJobsVerdict.errors.join('; ')).toBe(true);

    const unauthCreds = await getV1Credentials(new NextRequest('http://127.0.0.1/api/v1/storage/credentials'));
    expect(unauthCreds.status).toBe(401);
    const unauthCredsVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/storage/credentials',
      'get',
      401,
      'application/problem+json',
      await unauthCreds.json()
    );
    expect(unauthCredsVerdict.valid, unauthCredsVerdict.errors.join('; ')).toBe(true);

    const unauthRotate = await postV1WebhookRotate(
      new NextRequest('http://127.0.0.1/api/v1/webhooks/secrets/rotate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ gracePeriodSeconds: 3600 }),
      })
    );
    expect(unauthRotate.status).toBe(401);
    const unauthRotateVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/webhooks/secrets/rotate',
      'post',
      401,
      'application/problem+json',
      await unauthRotate.json()
    );
    expect(unauthRotateVerdict.valid, unauthRotateVerdict.errors.join('; ')).toBe(true);

    // Authenticated empty job list 200
    const listRes = await getV1Jobs(
      new NextRequest('http://127.0.0.1/api/v1/jobs', { headers: { authorization: `Bearer ${apiKey}` } })
    );
    expect(listRes.status).toBe(200);
    const listVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/jobs',
      'get',
      200,
      'application/json',
      await listRes.json()
    );
    expect(listVerdict.valid, listVerdict.errors.join('; ')).toBe(true);

    // Authenticated async job creation 202 + status read 200 + 404 missing
    const jobForm = new FormData();
    jobForm.append('file', new File(['k,v\n1,2\n'], 'job.csv', { type: 'text/csv' }));
    jobForm.append('targetFormat', 'json');
    const createRes = await postV1Jobs(
      new NextRequest('http://127.0.0.1/api/v1/jobs', {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}` },
        body: jobForm,
      })
    );
    expect(createRes.status).toBe(202);
    const createdBody = (await createRes.json()) as { jobId: string };
    const createVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/jobs',
      'post',
      202,
      'application/json',
      createdBody
    );
    expect(createVerdict.valid, createVerdict.errors.join('; ')).toBe(true);

    const statusRes = await getV1JobById(
      new NextRequest(`http://127.0.0.1/api/v1/jobs/${createdBody.jobId}`, {
        headers: { authorization: `Bearer ${apiKey}` },
      }),
      { params: Promise.resolve({ id: createdBody.jobId }) }
    );
    expect(statusRes.status).toBe(200);
    const statusVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/jobs/{id}',
      'get',
      200,
      'application/json',
      await statusRes.json()
    );
    expect(statusVerdict.valid, statusVerdict.errors.join('; ')).toBe(true);

    const missingRes = await getV1JobById(
      new NextRequest('http://127.0.0.1/api/v1/jobs/job-does-not-exist-000', {
        headers: { authorization: `Bearer ${apiKey}` },
      }),
      { params: Promise.resolve({ id: 'job-does-not-exist-000' }) }
    );
    expect(missingRes.status).toBe(404);
    const missingVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/jobs/{id}',
      'get',
      404,
      'application/problem+json',
      await missingRes.json()
    );
    expect(missingVerdict.valid, missingVerdict.errors.join('; ')).toBe(true);

    // Authenticated empty credentials list 200
    const credsRes = await getV1Credentials(
      new NextRequest('http://127.0.0.1/api/v1/storage/credentials', { headers: { authorization: `Bearer ${apiKey}` } })
    );
    expect(credsRes.status).toBe(200);
    const credsVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/storage/credentials',
      'get',
      200,
      'application/json',
      await credsRes.json()
    );
    expect(credsVerdict.valid, credsVerdict.errors.join('; ')).toBe(true);

    // Cancel queued job via DELETE /api/v1/jobs/{id} and validate 200 contract.
    const cancelRes = await deleteV1JobById(
      new NextRequest(`http://127.0.0.1/api/v1/jobs/${createdBody.jobId}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${apiKey}` },
      }),
      { params: Promise.resolve({ id: createdBody.jobId }) }
    );
    expect(cancelRes.status).toBe(200);
    const cancelVerdict = validateAgainstOpenApiResponse(
      validator,
      spec,
      '/api/v1/jobs/{id}',
      'delete',
      200,
      'application/json',
      await cancelRes.json()
    );
    expect(cancelVerdict.valid, cancelVerdict.errors.join('; ')).toBe(true);
  });
});
