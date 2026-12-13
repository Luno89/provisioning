import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EVIDENCE_VARIABLE, FAILING_MARKER } from './failure-evidence.js';
import { liveSteps, stepFailuresIn, stepsIo } from './live-steps.js';

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

describe('a live suite\'s failed steps, kept where tests/lib/run-live.ts reads them', () => {
  it('keeps every failed step in the run\'s evidence folder, marks the run failing, and points at the run\'s log', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'live-steps-'));
    folders.push(folder);
    const quiet = { ...stepsIo({ [EVIDENCE_VARIABLE]: folder }), log: () => undefined, error: () => undefined };
    const steps = liveSteps('routing-live', { io: quiet });
    steps.independent('mail', 'the instance emails its owner', async () => { throw new Error('no mail came'); });
    steps.dependent('nested', 'nested addresses', async () => { throw new Error('still issuing'); });
    steps.dependent('put-back', 'routing puts back what it changed', async () => undefined);

    await expect(steps.run()).rejects.toThrow('2 steps of routing-live failed');

    expect(existsSync(join(folder, FAILING_MARKER))).toBe(true);
    const kept = stepFailuresIn(folder);
    expect(kept?.failures.map(({ id, logs }) => [id, logs])).toEqual([['mail', join(folder, 'run.log')], ['nested', join(folder, 'run.log')]]);
    expect(kept?.notRun.map(({ id }) => id)).toEqual(['put-back']);
  });

  it('finds nothing kept when no step failed', () => {
    const folder = mkdtempSync(join(tmpdir(), 'live-steps-'));
    folders.push(folder);
    expect(stepFailuresIn(folder)).toBeUndefined();
  });
});
