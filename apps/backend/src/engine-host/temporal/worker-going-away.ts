import { ApplicationFailure, CancelledFailure } from '@temporalio/common';
import { ignore } from '@koala/engine-core/failures';

export const WORKER_GOING_AWAY = 'WorkerGoingAway';

export const attemptOver = (reason: unknown): boolean => reason instanceof CancelledFailure && reason.message !== 'CANCELLED';

export function stoppedOrHandedBack(cancelled: AbortSignal | undefined, stop: AbortController, stopped: string, what: string): Promise<never> {
  const handedBack = new Promise<never>((_resolve, reject) => {
    const heard = (): void => {
      if (attemptOver(cancelled?.reason)) reject(ApplicationFailure.retryable(`this attempt at ${what} is over (${(cancelled?.reason as Error).message}), so it runs again`, WORKER_GOING_AWAY));
      else stop.abort(stopped);
    };
    if (cancelled?.aborted) heard();
    else cancelled?.addEventListener('abort', heard, { once: true });
  });
  handedBack.catch(ignore('the call races this against its work and is handed the rejection there; this copy only keeps an unraced one from going unhandled'));
  return handedBack;
}
