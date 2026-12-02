import { ApplicationFailure, CancelledFailure, TemporalFailure } from '@temporalio/common';
import { failureOf } from './failures.js';
import { heartbeatWhileRunning } from './liveness.js';
import { traceActivities } from './telemetry.js';
import { carryWorkFor } from './work-for.js';
import { killOnCancel } from './stops-with.js';

export { WAITING_RETRY } from './failures.js';

interface Execute {
  execute<I>(input: I, next: (input: I) => Promise<unknown>): Promise<unknown>;
}

export function classified(err: unknown): unknown {
  if (err instanceof TemporalFailure) return err;
  const failure = failureOf(err);
  const error = err instanceof Error ? err : undefined;
  return ApplicationFailure.create({
    message: error?.message ?? String(err),
    type: error?.name ?? typeof err,
    nonRetryable: failure.kind === 'final',
    ...(error ? { cause: error } : {}),
  });
}

export const ATTEMPT_OVER = 'AttemptOver';

export const attemptOver = (reason: unknown): reason is CancelledFailure => reason instanceof CancelledFailure && reason.message !== 'CANCELLED';

export const stoppedByItsRun = (signal: AbortSignal | undefined): boolean => signal?.aborted === true && !attemptOver(signal.reason);

const overWithoutAsking = (signal: AbortSignal | undefined): string | undefined =>
  signal?.aborted && attemptOver(signal.reason) ? signal.reason.message : undefined;

export function classifiedFailures() {
  const classifiesFailures = (ctx?: { cancellationSignal?: AbortSignal }): { inbound: Execute } => ({
    inbound: {
      async execute(input, next) {
        try {
          return await next(input);
        } catch (err) {
          const over = overWithoutAsking(ctx?.cancellationSignal);
          if (over && !(err instanceof CancelledFailure)) {
            throw ApplicationFailure.create({ message: `this attempt is over (${over}), so it runs again: ${err instanceof Error ? err.message : String(err)}`, type: ATTEMPT_OVER, nonRetryable: false, ...(err instanceof Error ? { cause: err } : {}) });
          }
          throw classified(err);
        }
      },
    },
  });
  return classifiesFailures;
}

export const activityInterceptors = () => [heartbeatWhileRunning(), traceActivities(), carryWorkFor(), killOnCancel(), classifiedFailures()];
