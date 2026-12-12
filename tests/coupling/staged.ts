import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';

export const STAGED = join(resolve(import.meta.dirname, '..', '..'), 'tests', '.coupling', 'staged');
export const COLLECTION = 'COUPLING_COVERAGE';
export const COLLECTION_OFF = 'off';
export const RUN_TAG = 'COUPLING_RUN';
export const RUN_ENDED = 'run-ended';
export const LOCKS = 'locks';

export const collecting = (env: NodeJS.ProcessEnv): string | undefined => {
  const dir = env[COLLECTION];
  return dir && dir !== COLLECTION_OFF ? dir : undefined;
};

export function collectUnlessGiven(env: NodeJS.ProcessEnv): void {
  env[COLLECTION] ??= STAGED;
}

export interface RunEnded { at: string; results: Record<string, string> }

const NUL = String.fromCharCode(0);

export const blobHash = (content: string | Buffer): string => {
  const bytes = typeof content === 'string' ? Buffer.from(content) : content;
  return createHash('sha1').update(`blob ${bytes.length}${NUL}`).update(bytes).digest('hex');
};

export const tierEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...env, [COLLECTION]: env[COLLECTION] ?? COLLECTION_OFF });
