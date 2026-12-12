import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, expect } from 'vitest';
import { COLLECTION, collecting, RUN_TAG } from './staged.js';

const staged = collecting(process.env);
if (staged) {
  const tag = process.env[RUN_TAG];
  if (!tag) throw new Error(`${COLLECTION} asks this run to keep what its tests prove, and ${RUN_TAG} names no run to keep it under: the proof reporter (tests/coupling/proof-reporter.ts) names each run, so add it to this config's reporters`);
  const { startCollecting } = await import('./collect.js');
  const { writePrelude } = await import('./shell-trace.js');
  const { stageLock } = await import('./proof-store.js');
  const { watchReach } = await import('./reach.js');
  const reach = watchReach();
  reach.taken();
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const dir = join(staged, tag);
  const lock = stageLock(staged, readFileSync(join(root, 'package-lock.json'), 'utf8'), readFileSync(join(root, 'dependencies.pins.json'), 'utf8'));
  const shellTrace = join(dir, `shell-${process.pid}-${randomUUID()}.trace`);
  process.env.COUPLING_SHELL_TRACE = shellTrace;
  process.env.COUPLING_SHELL_PRELUDE = writePrelude(dir);
  const shellUnits = join(dir, `shell-units-${process.pid}-${randomUUID()}`);
  process.env.COUPLING_SHELL_UNITS = shellUnits;
  const chartTrace = join(dir, `chart-${process.pid}-${randomUUID()}.trace`);
  process.env.COUPLING_CHART_TRACE = chartTrace;
  const children = join(dir, `children-${process.pid}-${randomUUID()}`);
  const collector = await startCollecting({ dir, root, shellTrace, shellUnits, chartTrace, children, lock, reached: () => reach.taken(), keep: (file) => !file.startsWith('..') && !file.includes('node_modules') && !/\.test\.tsx?$/.test(file) });
  Object.assign(process.env, collector.childEnv);
  afterEach(() => collector.part());
  afterAll(async () => {
    await collector.take(expect.getState().testPath ?? 'unknown');
    rmSync(children, { recursive: true, force: true });
  });
}
