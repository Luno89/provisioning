import { join, resolve } from 'node:path';
import type { TestRun } from '@koala/environments';
import type { Memory } from '../lib/memory.js';
import type { Leftovers } from './sweep.js';
import { TIMED_LOCKS } from './timed-lock.js';

export interface ClusterTurn {
  take(): Promise<void>;
  memory(): Memory;
  sweep(): Promise<void>;
  again(): Promise<void>;
  say(line: string): void;
}

export async function takeClusterTurn(turn: ClusterTurn, needsMB: number): Promise<void> {
  await turn.take();
  const first = turn.memory();
  if (first.totalMB < needsMB) throw new Error(`a run that starts clusters needs ${needsMB} MB of memory and this computer has ${first.totalMB} MB in all`);
  if (first.availableMB >= needsMB) return;
  await turn.sweep();
  let { availableMB } = turn.memory();
  if (availableMB >= needsMB) return;
  turn.say(`waiting for memory: a run that starts clusters needs ${needsMB} MB and ${availableMB} MB is available`);
  while (availableMB < needsMB) {
    await turn.again();
    ({ availableMB } = turn.memory());
  }
  turn.say(`${availableMB} MB is available, so the run starts`);
}

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const WATCHER_NEEDS = ['PATH', 'HOME', 'DOCKER_HOST', TIMED_LOCKS];

export interface Watched { run: TestRun; leftovers: Leftovers }

export function watchCommand(run: TestRun, leftovers: Leftovers, env: NodeJS.ProcessEnv): { command: string; args: string[] } {
  const kept = WATCHER_NEEDS.flatMap((name) => (env[name] === undefined ? [] : [`--setenv=${name}=${env[name]}`]));
  return {
    command: 'systemd-run',
    args: ['--user', '--collect', '--quiet', `--unit=koala-test-watch-${run.pid}-${run.started}`, `--working-directory=${CHECKOUT}`, ...kept, join(CHECKOUT, 'node_modules', '.bin', 'tsx'), join(import.meta.dirname, 'run-watch.ts'), JSON.stringify({ run, leftovers } satisfies Watched)],
  };
}
