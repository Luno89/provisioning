import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appliedOf, recordApplied, recordApplying } from './applied.js';
import type { StepRecord } from './registry.js';
import { runFolder, type TestRun } from './run.js';

const made: string[] = [];
afterEach(async () => { for (const folder of made.splice(0)) await rm(folder, { recursive: true, force: true }); });

const recordOf = (name: string): StepRecord => ({ description: 'applied-test', module: '@koala/environments/applied-test', place: { name } });

describe('what a test run applied, recorded by every worker of the run at once', () => {
  it('keeps every record when the run\'s workers record steps at the same moment', async () => {
    const root = await mkdtemp(join(tmpdir(), 'koala-applied-'));
    made.push(root);
    const run: TestRun = { root, checkout: 'checkout', pid: process.pid, started: '1' };
    await mkdir(runFolder(run), { recursive: true });
    const records = Array.from({ length: 24 }, (_, index) => recordOf(`step-${index}`));
    await Promise.all(records.map(async (record) => {
      await recordApplying(run, record);
      await recordApplied(run, record);
    }));
    const held = await appliedOf(runFolder(run));
    expect(held.map((one) => one.place.name).sort()).toEqual(records.map((record) => record.place.name).sort());
    expect(new Set(held.map((one) => one.state))).toEqual(new Set(['applied']));
  });
});
