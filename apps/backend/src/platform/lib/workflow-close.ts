import type { WorkflowRun } from './workflows.js';
import { failureOf, grpcConnectionClosed } from '@koala/engine-core/failures';
import { reopening, type Reopening } from '@koala/engine-core/reopening';
import { failureReason } from './temporal-failure.js';

export type ClosedAs = 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'TERMINATED' | 'TIMED_OUT' | 'CONTINUED_AS_NEW' | 'NOT_FOUND' | 'RUNNING';

const named = (err: unknown, ...names: string[]): boolean => names.includes((err as { name?: string } | undefined)?.name ?? '');

export const NOT_IN_TEMPORAL = 'Temporal no longer has its workflow, so how it ended cannot be read';

const innermost = (err: unknown): string => {
  let at = err as { message?: string; cause?: unknown } | undefined;
  let said = at?.message ?? String(err);
  while (at?.cause) {
    at = at.cause as { message?: string; cause?: unknown };
    if (at.message) said = at.message;
  }
  return said;
};

export async function workflowResult<T = unknown>(run: Pick<WorkflowRun, 'result'>, signal?: AbortSignal): Promise<T> {
  try {
    return await run.result() as T;
  } catch (err) {
    if (signal?.aborted || !grpcConnectionClosed(err)) throw err;
    return workflowResult(run, signal);
  }
}

export async function closedWith(run: Pick<WorkflowRun, 'result' | 'describe'>, signal?: AbortSignal): Promise<{ as: ClosedAs; why?: string | undefined }> {
  let why: string | undefined;
  try {
    await workflowResult(run, signal);
  } catch (err) {
    if (named(err, 'WorkflowNotFoundError')) return { as: 'NOT_FOUND', why: NOT_IN_TEMPORAL };
    if (!named(err, 'WorkflowFailedError', 'WorkflowContinuedAsNewError')) throw err;
    if (named(err, 'WorkflowFailedError')) why = innermost(err);
  }
  try {
    return { as: (await run.describe()).status.name as ClosedAs, ...(why ? { why } : {}) };
  } catch (err) {
    if (named(err, 'WorkflowNotFoundError')) return { as: 'NOT_FOUND', why: NOT_IN_TEMPORAL };
    throw err;
  }
}

export async function closedAs(run: Pick<WorkflowRun, 'result' | 'describe'>, signal?: AbortSignal): Promise<ClosedAs> {
  return (await closedWith(run, signal)).as;
}

export type WorkflowEnding = { ended: unknown } | { failed: string };

export async function endingOf(run: Pick<WorkflowRun, 'result'>, again: Reopening = reopening()): Promise<WorkflowEnding> {
  for (;;) {
    try {
      return { ended: await run.result() };
    } catch (err) {
      if (named(err, 'WorkflowFailedError')) return { failed: failureReason('FAILED', err) };
      if (failureOf(err).kind === 'final') throw err;
      await again.after();
    }
  }
}
