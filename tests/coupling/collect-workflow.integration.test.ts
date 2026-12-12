import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bundled, realTemporalEnvironment } from '../../apps/backend/src/workflows/testing/temporal-test-env.js';
import { testWorker, uniqueName } from '../../apps/backend/src/workflows/testing/test-worker.js';
import { startedFor } from '../../apps/backend/src/platform/lib/workflow-owner.js';
import { ROOT, runsIn } from './artifacts.js';
import { startCollecting } from './collect.js';

const FIXTURE = 'tests/coupling/fixture-workflow/workflow.ts';
const dir = mkdtempSync(join(tmpdir(), 'koala-collect-workflow-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('what a workflow runs inside the real Temporal worker, gathered', () => {
  it('names the workflow source\'s functions the worker\'s threads ran, and not those they never called', async () => {
    const children = join(dir, 'children');
    const collector = await startCollecting({ dir, root: ROOT, keep: (file) => file === FIXTURE, children });
    const before = { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE, NODE_OPTIONS: process.env.NODE_OPTIONS };
    Object.assign(process.env, collector.childEnv);
    const env = await realTemporalEnvironment();
    try {
      const taskQueue = uniqueName('collect-workflow');
      const worker = await testWorker(env, { taskQueue, workflowBundle: await bundled(join(ROOT, FIXTURE)) });
      const said = await worker.runUntil(env.client.workflow.execute('countingWorkflow', { taskQueue, workflowId: uniqueName('counting'), args: ['word'], ...startedFor('owner-1') }));
      expect(said).toBe('word counted');
    } finally {
      await env.teardown();
      for (const [name, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    await collector.take(join(ROOT, 'tests/coupling/collect-workflow.integration.test.ts'));
    const ranges = runsIn(dir).flatMap((record) => record.files[FIXTURE] ?? []);
    const calls = (fn: string): number => ranges.filter((range) => range.fn === fn).reduce((sum, range) => sum + range.count, 0);
    expect(calls('countedInTheWorker')).toBeGreaterThan(0);
    expect(calls('countingWorkflow')).toBeGreaterThan(0);
    expect(calls('neverRun')).toBe(0);
  });
});
