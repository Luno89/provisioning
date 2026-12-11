import { DEPENDENCIES, DependencyDownError, failureOf, type DependencyId, type DependencyReporter } from './dependencies.js';

export interface DependencyWaits extends DependencyReporter {
  answering(dependency: DependencyId, signal?: AbortSignal): Promise<void>;
}

export interface FollowedThrough {
  what: string;
  waits: DependencyWaits | undefined;
  signal?: AbortSignal | undefined;
  failed(why: string): Promise<void>;
  log(line: string): void;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const named = (err: unknown): string => String((err as { name?: unknown } | undefined)?.name ?? '');

function downOn(err: unknown, waits: DependencyWaits | undefined): DependencyDownError | undefined {
  if (err instanceof DependencyDownError) return err;
  if (!waits || failureOf(err).kind !== 'temporary' || !named(err).startsWith('Mongo')) return undefined;
  const thrown = waits.failed('mongo', err);
  return thrown instanceof DependencyDownError ? thrown : undefined;
}

export function followThrough(settle: () => Promise<void>, how: FollowedThrough): Promise<void> {
  return attempt(settle, how, undefined);
}

async function attempt(step: () => Promise<void>, how: FollowedThrough, failing: string | undefined): Promise<void> {
  if (how.signal?.aborted) return;
  let failure: unknown;
  try {
    await step();
    return;
  } catch (err) {
    failure = err;
  }
  if (how.signal?.aborted) return;
  const down = downOn(failure, how.waits);
  if (down && how.waits) {
    how.log(`${how.what} is recorded once ${DEPENDENCIES[down.dependency].name} answers again: ${down.reason}`);
    try {
      await how.waits.answering(down.dependency, how.signal);
      return attempt(step, how, failing);
    } catch (refused) {
      if (how.signal?.aborted) return;
      failure = refused;
    }
  }
  if (failing !== undefined) {
    how.log(`${how.what} ended, and could not be recorded as failed (${failing}): ${messageOf(failure)}`);
    return;
  }
  const why = `Koala could not record how ${how.what} ended: ${messageOf(failure)}`;
  how.log(why);
  return attempt(() => how.failed(why), how, why);
}
