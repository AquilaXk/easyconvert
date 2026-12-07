import { NextRequest, NextResponse } from 'next/server';
import { validateApiAccess, authErrorHeaders } from '@/lib/api-keys/guard';
import { conversionQueue } from '@/lib/queue/conversion-queue';
import { cancelSingleGraphJob, cancelSingleQueueJob } from '@/lib/queue/cancel-work';
import { graphScheduler, type GraphExecutionState } from '@/lib/queue/graph';
import { normalizeNodeCompletionEngine } from '@/lib/queue/graph/scheduler-types';
import { graphProgress } from '@/lib/queue/graph/graph-progress';
import { graphJobResult } from '@/lib/queue/graph/graph-result';
import { namedJobFields } from '@/lib/jobs/named-task-report';
import { nodeJobCancelRefusal } from '@/lib/queue/graph/node-jobs';
import { createProblemDetailsResponse } from '@/lib/api/problem-details';
import { withRateLimitHeaders } from '@/lib/api/rate-limit';
import { withQueueErrors } from '@/lib/api/queue-error-response';
import { publicJobFailedReason } from '@/lib/api/typed-failure-response';
import { redactForOutput } from '@/lib/security/redact';
import { maskServerText } from '@/lib/security/server-paths';
import { engineTraceFields } from '@/lib/api/engine-trace';
import { conversionWarningsFields } from '@/lib/api/conversion-warnings';
import { droppedStreamsFields } from '@/lib/api/dropped-streams';
import type { ConversionJobResult } from '@/lib/types';
import { resultAvailability } from '@/lib/storage/retention-service';

export const dynamic = 'force-dynamic';

const JOBS_PATH = '/api/v1/jobs';

function jobNotFoundResponse(jobId: string, instanceUri: string): NextResponse {
  return createProblemDetailsResponse(404, `Job with ID "${jobId}" not found.`, instanceUri, 'Not Found');
}

/** Stored text is masked again on the way out: rows written by older versions may still quote a secret or path. */
function maskedText(text: string | undefined): string | undefined {
  return text === undefined ? undefined : maskServerText(text);
}

/** The stored result with its engine fields in the public form: a result written by another version is not trusted. */
function publicResult(result: ConversionJobResult | undefined): ConversionJobResult | undefined {
  if (!result) return result;
  const view: ConversionJobResult = { ...result };
  delete view.engineUsed;
  delete view.engine;
  delete view.engineVersion;
  delete view.fallbackReason;
  delete view.droppedStreams;
  delete view.warnings;
  return { ...view, ...engineTraceFields(result), ...droppedStreamsFields(result), ...conversionWarningsFields(result) };
}

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, context: RouteContext) {
  return withQueueErrors(req.nextUrl?.pathname || JOBS_PATH, () => readJob(req, context));
}

async function readJob(req: NextRequest, context: RouteContext) {
  const resolvedParams = await Promise.resolve(context.params);
  const jobId = resolvedParams.id;
  const instanceUri = req.nextUrl?.pathname || `/api/v1/jobs/${jobId || ''}`;

  const auth = await validateApiAccess(req, { requiredUnits: 0, requiredScope: 'convert:read' });
  if (!auth.authorized || !auth.user) {
    return withRateLimitHeaders(
      createProblemDetailsResponse(
        auth.status ?? 401,
        auth.error ?? 'Unauthorized',
        instanceUri,
        undefined,
        auth.problemType,
        authErrorHeaders(auth)
      ),
      auth.rateLimit
    );
  }

  return withRateLimitHeaders(await readJobAuthorized(jobId, auth.user.id, instanceUri), auth.rateLimit);
}

async function readJobAuthorized(jobId: string, userId: string, instanceUri: string) {

  if (!jobId) {
    return createProblemDetailsResponse(
      400,
      'Missing job ID in request path.',
      instanceUri,
      'Bad Request'
    );
  }

  const job = await conversionQueue.getJob(jobId);
  const graphState = await graphScheduler.getGraphState(jobId);
  if (!job && !graphState) {
    return jobNotFoundResponse(jobId, instanceUri);
  }

  // Enforce tenant boundary: foreign jobs return 404 so job IDs cannot be probed.
  const ownerId = job ? job.data?.userId : graphState?.ownerUserId;
  if (!ownerId || ownerId !== userId) {
    return jobNotFoundResponse(jobId, instanceUri);
  }

  const nodesResponse = graphState
    ? Object.fromEntries(
        Object.entries(graphState.nodes).map(([nid, ns]) => {
          const normalizedEngine = normalizeNodeCompletionEngine(ns);
          return [
            nid,
            {
              status: ns.status,
              outputs: ns.outputs || [],
              error: maskedText(ns.error),
              ...(normalizedEngine ? engineTraceFields(normalizedEngine) : {}),
            },
          ];
        })
      )
    : undefined;

  if (!job) {
    // A graph job has no queue job of its own; the 404 check above guarantees its state.
    const state = graphState as GraphExecutionState;
    return NextResponse.json({
      success: true,
      jobId,
      status: state.status,
      progress: graphProgress(state),
      sourceFormat: state.sourceFormat,
      targetFormat: state.targetFormat,
      originalFilename: state.originalFilename,
      createdAt: state.createdAt,
      finishedOn: state.finishedAt,
      failedReason: maskedText(state.failedReason),
      // A job submitted as named tasks reports each task by its name where a pipeline job echoes its submitted stages.
      ...(state.namedTasks ? namedJobFields(state) : { tasks: redactForOutput(state.tasks), result: await graphJobResult(state) }),
      graph: redactForOutput(state.graph),
      nodes: nodesResponse,
    });
  }

  return NextResponse.json({
    success: true,
    jobId: job.id,
    status: graphState ? graphState.status : job.state,
    progress: job.progress,
    sourceFormat: job.data?.sourceFormat,
    targetFormat: job.data?.targetFormat,
    originalFilename: job.data?.originalFilename,
    fileSize: job.data?.fileSize,
    createdAt: job.timestamp,
    processedOn: job.processedOn,
    finishedOn: job.finishedOn,
    attemptsMade: job.attemptsMade,
    failedReason: graphState?.failedReason
      ? maskedText(graphState.failedReason)
      : publicJobFailedReason({
          state: job.state,
          failedReason: job.failedReason,
          failedStatus: job.failedStatus,
          attemptsMade: job.attemptsMade,
        }),
    failedCode: job.failedCode,
    failedStatus: job.failedStatus,
    ...engineTraceFields(job.returnvalue ?? {}),
    ...droppedStreamsFields(job.returnvalue ?? {}),
    ...conversionWarningsFields(job.returnvalue ?? {}),
    result: publicResult(job.returnvalue),
    retention: job.returnvalue?.resultKey ? await resultAvailability(job.returnvalue.resultKey) : undefined,
    tasks: redactForOutput(job.data?.tasks),
    graph: redactForOutput(graphState?.graph || job.data?.graph),
    nodes: nodesResponse,
    logs: job.logs?.map(maskServerText),
  });
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  return withQueueErrors(req.nextUrl?.pathname || JOBS_PATH, () => cancelJobRequest(req, context));
}

async function cancelJobRequest(req: NextRequest, context: RouteContext) {
  const resolvedParams = await Promise.resolve(context.params);
  const jobId = resolvedParams.id;
  const instanceUri = req.nextUrl?.pathname || `/api/v1/jobs/${jobId || ''}`;

  // Require write access to cancel conversion job
  const auth = await validateApiAccess(req, { requiredUnits: 0, requiredScope: 'convert:write' });
  if (!auth.authorized || !auth.user) {
    return withRateLimitHeaders(
      createProblemDetailsResponse(
        auth.status ?? 401,
        auth.error ?? 'Unauthorized',
        instanceUri,
        undefined,
        auth.problemType,
        authErrorHeaders(auth)
      ),
      auth.rateLimit
    );
  }

  return withRateLimitHeaders(await cancelJobAuthorized(jobId, auth.user.id, instanceUri), auth.rateLimit);
}

async function cancelJobAuthorized(jobId: string, userId: string, instanceUri: string) {

  if (!jobId) {
    return createProblemDetailsResponse(
      400,
      'Missing job ID in request path.',
      instanceUri,
      'Bad Request'
    );
  }

  const job = await conversionQueue.getJob(jobId);
  if (!job) {
    return cancelGraphJob(jobId, userId, instanceUri);
  }

  // Enforce tenant boundary: foreign jobs return 404 so job IDs cannot be probed.
  if (!job.data?.userId || job.data.userId !== userId) {
    return jobNotFoundResponse(jobId, instanceUri);
  }

  const nodeRefusal = nodeJobCancelRefusal(job.data);
  if (nodeRefusal) {
    return createProblemDetailsResponse(409, nodeRefusal.detail, instanceUri, 'Conflict', undefined, undefined, undefined, { graphId: nodeRefusal.graphId });
  }

  if (job.state === 'completed') {
    return createProblemDetailsResponse(
      409,
      'Job has already completed and cannot be cancelled.',
      instanceUri,
      'Conflict'
    );
  }

  // The queue's cancellation listener refunds the reserved quota unit and publishes the cancel event exactly once.
  const cancelled = await cancelSingleQueueJob(jobId, 'Cancelled by user');
  if (!cancelled) {
    return createProblemDetailsResponse(
      409,
      `Unable to cancel job in state "${job.state}".`,
      instanceUri,
      'Conflict'
    );
  }

  return NextResponse.json({
    success: true,
    jobId,
    status: 'cancelled',
    cancelled: true,
    message: 'Job was successfully cancelled and quota reservation was refunded.',
  });
}


/** Cancels a graph job, which has no queue job of its own. */
async function cancelGraphJob(jobId: string, userId: string, instanceUri: string) {
  const state = await graphScheduler.getGraphState(jobId);
  if (!state || state.ownerUserId !== userId) {
    return jobNotFoundResponse(jobId, instanceUri);
  }
  // cancelSingleGraphJob cancels every node job and refunds the graph's quota reservation.
  if (state.status !== 'running' || !(await cancelSingleGraphJob(jobId, 'Cancelled by user'))) {
    return createProblemDetailsResponse(
      409,
      `Unable to cancel job in state "${state.status}".`,
      instanceUri,
      'Conflict'
    );
  }
  return NextResponse.json({
    success: true,
    jobId,
    status: 'cancelled',
    cancelled: true,
    message: 'Job was successfully cancelled and quota reservation was refunded.',
  });
}
