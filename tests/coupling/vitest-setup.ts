import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, expect } from 'vitest';

const dir = process.env.COUPLING_COVERAGE;
if (dir) {
  const { startCollecting } = await import('./collect.js');
  const { writePrelude } = await import('./shell-trace.js');
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const shellTrace = join(dir, `shell-${process.pid}-${randomUUID()}.trace`);
  process.env.COUPLING_SHELL_TRACE = shellTrace;
  process.env.COUPLING_SHELL_PRELUDE = writePrelude(dir);
  const shellUnits = join(dir, `shell-units-${process.pid}-${randomUUID()}`);
  process.env.COUPLING_SHELL_UNITS = shellUnits;
  const chartTrace = join(dir, `chart-${process.pid}-${randomUUID()}.trace`);
  process.env.COUPLING_CHART_TRACE = chartTrace;
  const children = join(dir, `children-${process.pid}-${randomUUID()}`);
  const collector = await startCollecting({ dir, root, shellTrace, shellUnits, chartTrace, children, keep: (file) => !file.startsWith('..') && !file.includes('node_modules') && !/\.test\.tsx?$/.test(file) });
  Object.assign(process.env, collector.childEnv);
  afterEach(() => collector.part());
  afterAll(async () => {
    await collector.take(expect.getState().testPath ?? 'unknown');
    rmSync(children, { recursive: true, force: true });
  });
}
