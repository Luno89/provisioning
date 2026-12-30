import childProcess from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join, resolve } from 'node:path';
import { beforeEachCall } from './keep-real-properties.js';
import { commandOf } from './started-command.js';
import { dependencyStarted, startedFrom, startVerdict, type TestOwnStarts } from './dependency-start.js';

const REPO = resolve(import.meta.dirname, '..', '..');
export const TEST_OWN_STARTS = join(REPO, 'tests', 'tiers', 'test-own-starts.json');
export const RECORD_VARIABLE = 'KOALA_TEST_OWN_RECORD';
const INSTALLED = Symbol.for('koala.dependency-guard');

function wholeStack(): string {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = Infinity;
  try {
    return new Error().stack ?? '';
  } finally {
    Error.stackTraceLimit = limit;
  }
}

export function guardDependencyStarts(allowed: TestOwnStarts = JSON.parse(readFileSync(TEST_OWN_STARTS, 'utf8')) as TestOwnStarts): void {
  const holder = globalThis as Record<symbol, unknown>;
  if (holder[INSTALLED]) return;
  holder[INSTALLED] = true;
  const recordTo = process.env[RECORD_VARIABLE];
  for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const) {
    const real = childProcess[name] as (...args: unknown[]) => unknown;
    (childProcess as unknown as Record<string, unknown>)[name] = beforeEachCall(real, (command, ...rest) => {
      const { program, args } = commandOf(command, rest);
      const started = dependencyStarted(program, args);
      if (started === undefined) return;
      const from = startedFrom(wholeStack(), REPO);
      const refused = startVerdict(started, from, allowed);
      if (refused === undefined) return;
      if (!recordTo) throw new Error(refused);
      appendFileSync(recordTo, `${JSON.stringify({ file: from && 'test' in from ? from.test : null, started })}\n`);
    });
  }
  syncBuiltinESMExports();
}

guardDependencyStarts();
