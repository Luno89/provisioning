import { ApplicationFailure } from '@temporalio/common';
import { attemptOver } from '@koala/engine-core';
import { ignore } from '@koala/engine-core/failures';

export const WORKER_GOING_AWAY = 'WorkerGoingAway';

export function stoppedOrHandedBack(cancelled: AbortSignal | undefined, stop: AbortController, stopped: string, what: string): Promise<never> {
  const handedBack = new Promise<never>((_resolve, reject) => {
    const heard = (): void => {
      const reason: unknown = cancelled?.reason;
      if (attemptOver(reason)) {
        reject(ApplicationFailure.retryable(`this attempt at ${what} is over (${reason.message}), so it runs again`, WORKER_GOING_AWAY));
        stop.abort(reason);
      } else stop.abort(stopped);
    };
    if (cancelled?.aborted) heard();
    else cancelled?.addEventListener('abort', heard, { once: true });
  });
  handedBack.catch(ignore('the call races this against its work and is handed the rejection there; this copy only keeps an unraced one from going unhandled'));
  return handedBack;
}
