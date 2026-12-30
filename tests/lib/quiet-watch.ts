import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { dirname, resolve } from 'node:path';
import { SAID_AT_ONCE } from './at-once.js';
import { here } from './processes.js';
import { GROUP, QUIET_AFTER_MS } from './test-runs.js';

const ROOT = resolve(import.meta.dirname, '..', '..');
const TSX = resolve(ROOT, 'node_modules', '.bin', 'tsx');
const STATUS = resolve(import.meta.dirname, 'test-status.ts');
const STDOUT = 1;

export interface QuietWatch { env: Record<string, string>; stop: () => void; ended: Promise<void> }
export interface QuietWatchOptions { after?: number; out?: number | 'inherit'; env?: Record<string, string>; progress?: boolean; said?: string }

export function watchQuiet(options: QuietWatchOptions = {}): QuietWatch {
  const group = randomUUID();
  const out = options.out ?? 'inherit';
  const { said } = options;
  if (said !== undefined) {
    mkdirSync(dirname(said), { recursive: true });
    writeFileSync(said, '', { flag: 'a' });
  }
  const watcher = here.start({ command: TSX, args: [STATUS, 'watch', group, String(options.after ?? QUIET_AFTER_MS), options.progress ? 'progress' : 'quiet', ...(said === undefined ? [] : [said])], env: options.env ?? {} }, { input: new PassThrough(), outputFd: out === 'inherit' ? STDOUT : out, group: true });
  return {
    env: { [GROUP]: group, ...(said === undefined ? {} : { [SAID_AT_ONCE]: said }) },
    stop: () => { watcher.stop('SIGTERM'); },
    ended: watcher.exited.then(() => undefined),
  };
}
