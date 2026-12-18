import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ProcessId } from '@koala/environments/run';
import type { Ran, RanRange, Reached } from './collect.js';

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

export const runTag = (owner: ProcessId): string => `${owner.pid}-${owner.started}-${randomUUID()}`;

const NAMED_TAG = /^(\d+)-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function ownerOfTag(tag: string): ProcessId | undefined {
  const named = NAMED_TAG.exec(tag);
  return named ? { pid: Number(named[1]), started: named[2]! } : undefined;
}

const NUL = String.fromCharCode(0);

export const blobHash = (content: string | Buffer): string => {
  const bytes = typeof content === 'string' ? Buffer.from(content) : content;
  return createHash('sha1').update(`blob ${bytes.length}${NUL}`).update(bytes).digest('hex');
};

export const tierEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...env, [COLLECTION]: env[COLLECTION] ?? COLLECTION_OFF });

export interface Measuring { lock?: string; tags?: string[] }

export function measuredRun(root: string, label: string, files: Record<string, RanRange[]>, options: Measuring, reached?: Reached): Ran {
  const hashes: Record<string, string> = {};
  for (const file of [...Object.keys(files), label]) {
    const at = join(root, file);
    if (existsSync(at) && statSync(at).isFile()) hashes[file] = blobHash(readFileSync(at));
  }
  return { testFile: label, files, hashes, ...(options.lock ? { lock: options.lock } : {}), ...(options.tags ? { tags: options.tags } : {}), ...(reached ? { reached } : {}) };
}
