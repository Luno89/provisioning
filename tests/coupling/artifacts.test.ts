import { RUN_PARENT_VARIABLE, RUN_VARIABLE, runEnv, runStamp, type TestRun } from '@koala/environments';
import { describe, expect, it } from 'vitest';
import { failedReport, gatherEnv, gatherSummary, gatherWorkspace, layerScripts, type LayerRun } from './artifacts.js';

describe('the environment the gather runs tests in', () => {
  const run: TestRun = { root: '/tests', checkout: '/checkout', pid: 4242, started: '99' };

  it('runs workflows sandboxed as production does, even when the shell asked for Temporal debug mode', () => {
    expect(gatherEnv({ PATH: '/bin', TEMPORAL_DEBUG: '1' }, '/runs', run)).toEqual({ PATH: '/bin', COUPLING_COVERAGE: '/runs', [RUN_PARENT_VARIABLE]: runEnv(run)[RUN_VARIABLE] });
  });

  it('gathers nothing when the run is not covered, whatever the shell carried, saying so to the tests\' own config so it collects nothing either', () => {
    expect(gatherEnv({ PATH: '/bin', COUPLING_COVERAGE: '/old', TEMPORAL_DEBUG: '1' }, undefined, run)).toEqual({ PATH: '/bin', COUPLING_COVERAGE: 'off', [RUN_PARENT_VARIABLE]: runEnv(run)[RUN_VARIABLE] });
  });

  it('leaves each layer\'s vitest to name its own run of proofs, never one the shell carried', () => {
    expect(gatherEnv({ PATH: '/bin', COUPLING_RUN: 'an outer run' }, '/runs', run).COUPLING_RUN).toBeUndefined();
  });

  it('gives each layer it starts a run of its own, a child of the gather\'s, so a layer that dies leaves its pieces under a run that is gone', () => {
    const env = gatherEnv({ [RUN_VARIABLE]: 'an outer run' }, undefined, run);
    expect(env[RUN_VARIABLE]).toBeUndefined();
    expect(env[RUN_PARENT_VARIABLE]).toBe(runEnv(run)[RUN_VARIABLE]);
    const layer: TestRun = { root: '/tests', checkout: '/checkout', pid: 4343, started: '7', parent: env[RUN_PARENT_VARIABLE]! };
    const other: TestRun = { ...layer, pid: 4444 };
    expect(runStamp(runEnv(layer)).startsWith(runStamp(runEnv(run)))).toBe(true);
    expect(runStamp(runEnv(other)).startsWith(runStamp(runEnv(run)))).toBe(true);
    expect(runStamp(runEnv(layer))).not.toBe(runStamp(runEnv(other)));
  });
});

describe('what a failed workspace gather says', () => {
  it('names each failing file and test under the workspace with its error and the line it failed on, then where its whole output is, and says so when the run recorded none', () => {
    const named = 'a.test.ts > one: boom\n    at src/a.ts:3:9\n    3| throw new Error(\'boom\')\nb.test.ts: setup broke\n';
    expect(failedReport('backend', { named, log: '/r/tests/.coupling/in-process/backend.unit.log' })).toBe([
      'backend failed in:',
      '  a.test.ts > one: boom',
      '      at src/a.ts:3:9',
      '      3| throw new Error(\'boom\')',
      '  b.test.ts: setup broke',
      '  its whole output: /r/tests/.coupling/in-process/backend.unit.log',
    ].join('\n'));
    expect(failedReport('backend', { named: '', log: '/r/backend.unit.log' })).toBe('backend failed with no failing test or file recorded: read its log, /r/backend.unit.log');
  });
});

describe('the layers a workspace gather runs', () => {
  it('are the layer scripts its test script names, in order', () => {
    expect(layerScripts('backend', 'npm run test:unit && npm run test:component && npm run test:container')).toEqual(['test:unit', 'test:component', 'test:container']);
  });

  it('refuse a test script that is not a chain of layer scripts, since the gather could not run each layer of it', () => {
    expect(() => layerScripts('environments', 'vitest run')).toThrow('environments\'s test script is "vitest run"; the gather runs each layer it names, so it must be npm run test:<layer> joined by &&');
    expect(() => layerScripts('coupling', undefined)).toThrow('coupling has no test script; the gather runs each layer it names, so it must be npm run test:<layer> joined by &&');
  });

  it('runs every layer though an earlier one failed, and the workspace fails with the layers that did', async () => {
    const ran: string[] = [];
    const run = async (script: string, covered: boolean): Promise<LayerRun> => {
      ran.push(`${script}${covered ? '' : ' plain'}`);
      return script === 'test:unit' ? { seconds: 2, passed: false, failed: 'a.test.ts > one: boom\n', over: '', log: 'unit.log' } : { seconds: 3, passed: true, failed: '', over: '', log: 'other.log' };
    };
    const gathered = await gatherWorkspace(['test:unit', 'test:component', 'test:container'], run, false);
    expect(ran).toEqual(['test:unit', 'test:component', 'test:container']);
    expect(gathered.timing).toEqual({ seconds: 8, passed: false, layers: { unit: { seconds: 2, passed: false }, component: { seconds: 3, passed: true }, container: { seconds: 3, passed: true } } });
    expect(gathered.failed).toEqual({ unit: { named: 'a.test.ts > one: boom\n', log: 'unit.log' } });
  });

  it('starts no later layer once one failed when it stops at the first failure', async () => {
    const ran: string[] = [];
    const run = async (script: string): Promise<LayerRun> => { ran.push(script); return { seconds: 1, passed: script !== 'test:component', failed: '', over: '', log: 'x.log' }; };
    const gathered = await gatherWorkspace(['test:unit', 'test:component', 'test:container'], run, false, true);
    expect(ran).toEqual(['test:unit', 'test:component']);
    expect(gathered.timing.passed).toBe(false);
  });

  it('runs each layer again without coverage when its cost is asked, and keeps both times', async () => {
    const run = async (script: string, covered: boolean): Promise<LayerRun> => ({ seconds: covered ? 4 : 1, passed: covered || script !== 'test:unit', failed: covered ? '' : 'b.test.ts: slow\n', over: '', log: `${script}${covered ? '' : '-plain'}.log` });
    const gathered = await gatherWorkspace(['test:unit', 'test:integration'], run, true);
    expect(gathered.timing).toEqual({ seconds: 8, plainSeconds: 2, passed: true, layers: { unit: { seconds: 4, plainSeconds: 1, passed: true }, integration: { seconds: 4, plainSeconds: 1, passed: true } } });
    expect(gathered.failed).toEqual({});
    expect(gathered.plainFailed).toEqual({ unit: { named: 'b.test.ts: slow\n', log: 'test:unit-plain.log' } });
  });
});

describe('what the gather says when it ends', () => {
  it('names, under each layer, the tests and setups it ran past their budget', () => {
    const summary = gatherSummary([
      { workspace: 'backend', timing: { seconds: 6, passed: true, layers: { unit: { seconds: 2, passed: true }, component: { seconds: 4, passed: true } } }, failed: {}, plainFailed: {}, over: { component: 'a.component.test.ts > one: 12 s, past the 10 s budget\n' } },
    ]);
    expect(summary).toBe([
      'backend unit: passed in 2s with coverage',
      'backend component: passed in 4s with coverage',
      'backend component over budget, reported until each layer has a baseline:\n  a.component.test.ts > one: 12 s, past the 10 s budget',
    ].join('\n'));
  });

  it('names first what took much longer than usual, above every result', () => {
    const summary = gatherSummary([{ workspace: 'backend', timing: { seconds: 6, passed: true, layers: { unit: { seconds: 2, passed: true } } }, failed: {}, plainFailed: {}, over: {} }], ['a.test.ts took 64.7 min, usually 66 s over its last 5 runs']);
    expect(summary).toBe('‼ much slower than usual:\n  a.test.ts took 64.7 min, usually 66 s over its last 5 runs\nbackend unit: passed in 2s with coverage');
  });

  it('gives every layer of every workspace its result, then each failed layer\'s failures', () => {
    const summary = gatherSummary([
      { workspace: 'backend', timing: { seconds: 8, passed: false, layers: { unit: { seconds: 2, passed: false }, component: { seconds: 6, plainSeconds: 4, passed: true } } }, failed: { unit: { named: 'a.test.ts > one: boom\n', log: 'backend.unit.log' } }, plainFailed: {}, over: {} },
      { workspace: 'frontend', timing: { seconds: 1, passed: true, layers: { unit: { seconds: 1, passed: true } } }, failed: {}, plainFailed: { unit: { named: '', log: 'frontend.unit-plain.log' } }, over: {} },
    ]);
    expect(summary).toBe([
      'backend unit: FAILED in 2s with coverage',
      'backend component: passed in 6s with coverage, 4s without',
      'frontend unit: passed in 1s with coverage',
      'backend unit failed in:\n  a.test.ts > one: boom\n  its whole output: backend.unit.log',
      'frontend unit without coverage failed with no failing test or file recorded: read its log, frontend.unit-plain.log',
    ].join('\n'));
  });
});
