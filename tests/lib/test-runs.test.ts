import { describe, expect, it } from 'vitest';
import { aFile, MIN } from './fixture-runs.js';
import { afterTest, areaOf, fileEnded, heard, layerEndings, planned, progressLines, QUIET_AFTER_MS, quietLine, spoken, statusReport, testName, withWorkers, type LayerProgress, type RunningFile, type RunStatus, type TaskShape } from './test-runs.js';


describe('what a run heard', () => {
  it('keeps the last line said, and counts it as something happening', () => {
    expect(heard(aFile(), 'first\nsecond\n\n', 5_000)).toMatchObject({ lastLine: 'second', changedAt: 5_000 });
  });

  it('counts the same line said again as quiet, so a wait repeating itself does not look like progress', () => {
    const file = heard(aFile(), '    still waiting for x (y)', 5_000);
    expect(heard(file, '    still waiting for x (y)\n', 90_000)).toMatchObject({ lastLine: 'still waiting for x (y)', changedAt: 5_000 });
    expect(heard(file, '    still waiting for x (z)', 90_000).changedAt).toBe(90_000);
  });

  it('ignores output with no words in it', () => {
    expect(heard(aFile({ lastLine: 'before', changedAt: 1 }), '\n  \n', 9_000)).toMatchObject({ lastLine: 'before', changedAt: 1 });
  });
});

describe('how quiet is said', () => {
  it('says seconds under a minute and whole minutes after', () => {
    expect(spoken(42_400)).toBe('42 s');
    expect(spoken(4 * MIN + 59_000)).toBe('4 min');
  });

  it('names the file, what it is doing, how long it has been quiet and what it said last', () => {
    expect(quietLine(aFile({ lastLine: 'still waiting for every deployment to be failed (shop-3f2a1b: deploying)' }), 4 * MIN))
      .toBe('app-names.integration.test.ts › afterAll: quiet 4 min; last said: still waiting for every deployment to be failed (shop-3f2a1b: deploying)');
    expect(quietLine(aFile(), 4 * MIN)).toBe('app-names.integration.test.ts › afterAll: quiet 4 min; it has said nothing yet');
  });
});

describe('the status of every live run', () => {
  it('lists each run with its checkout, workspace, pid and how long it has run, then each file running and how long it has been quiet', () => {
    const runs: RunStatus[] = [
      { pid: 11, checkout: '/home/a/provisioning', workspace: 'apps/backend', startedAt: 0, files: { x: aFile({ changedAt: 3 * MIN, lastLine: 'still waiting for y' }) } },
      { pid: 12, checkout: '/home/a/wt', workspace: 'packages/provision', startedAt: 9 * MIN, files: {} },
    ];
    expect(statusReport(runs, 10 * MIN)).toEqual([
      '2 test runs live on this machine',
      '/home/a/provisioning · apps/backend · pid 11 · running 10 min · 1 file running',
      '  apps/backend/src/infrastructure/routes/app-names.integration.test.ts › afterAll: quiet 7 min; last said: still waiting for y',
      '/home/a/wt · packages/provision · pid 12 · running 1 min · no file running',
    ]);
    expect(statusReport([], 0)).toEqual(['no test runs are live on this machine']);
  });
});

describe('what a worker says its file is doing', () => {
  const tree = (): { first: TaskShape; second: TaskShape; last: TaskShape } => {
    const file: TaskShape = { id: 'f', name: 'x.test.ts', type: 'suite', mode: 'run', tasks: [] };
    file.file = file;
    const outer: TaskShape = { id: 's', name: 'the outer', type: 'suite', mode: 'run', suite: file, file, tasks: [] };
    const first: TaskShape = { id: 't1', name: 'does one', type: 'test', mode: 'run', suite: outer, file, result: { state: 'pass' } };
    const second: TaskShape = { id: 't2', name: 'does two', type: 'test', mode: 'run', suite: outer, file };
    const skipped: TaskShape = { id: 't3', name: 'is skipped', type: 'test', mode: 'skip', suite: file, file };
    const last: TaskShape = { id: 't4', name: 'does last', type: 'test', mode: 'run', suite: file, file };
    outer.tasks = [first, second];
    file.tasks = [outer, skipped, last];
    return { first, second, last };
  };

  it('names a test by its suites and its own name, leaving out the file', () => {
    expect(testName(tree().second)).toBe('the outer › does two');
    expect(testName(tree().last)).toBe('does last');
  });

  it('after a test, says the next is coming, a suite\'s afterAll, or the file\'s afterAll once no test is left to run', () => {
    const { first, second, last } = tree();
    expect(afterTest(first)).toBe('between tests');
    second.result = { state: 'pass' };
    expect(afterTest(second)).toBe('the outer › afterAll');
    last.result = { state: 'pass' };
    expect(afterTest(last)).toBe('afterAll');
  });

  it('takes what a worker said over what the run kept, when it is newer, and counts it as something happening', () => {
    const run: RunStatus = { pid: 7, checkout: '/c', workspace: 'w', startedAt: 0, files: { f: aFile({ doing: 'loading', doingSince: 10, changedAt: 20 }), g: aFile({ doing: 'loading', doingSince: 10, changedAt: 10 }) } };
    expect(withWorkers(run, [{ file: 'f', doing: 'a test', since: 30 }, { file: 'g', doing: 'older', since: 5 }, { file: 'h', doing: 'gone', since: 40 }]).files).toEqual({
      f: aFile({ doing: 'a test', doingSince: 30, changedAt: 30 }),
      g: aFile({ doing: 'loading', doingSince: 10, changedAt: 10 }),
    });
  });
});

describe('the area a test file belongs to', () => {
  it('is the area folder under src, a frontend feature, the workspace for a file at src\'s top, and the folder under tests', () => {
    expect(areaOf('apps/backend/src/infrastructure/routes/app-names.integration.test.ts')).toBe('infrastructure');
    expect(areaOf('apps/frontend/src/features/machines/components/AccountMachines.test.tsx')).toBe('machines');
    expect(areaOf('packages/engine-core/src/failures.test.ts')).toBe('engine-core');
    expect(areaOf('apps/backend/src/worker-cluster.integration.test.ts')).toBe('backend');
    expect(areaOf('tests/root-steps/harden-host.container.test.ts')).toBe('root-steps');
    expect(areaOf('packages/provision/testing/world.test.ts')).toBe('testing');
  });
});

describe('how far each layer of a run has come', () => {
  const files = [
    { layer: 'container', file: 'apps/backend/src/machines/a.container.test.ts' },
    { layer: 'container', file: 'apps/backend/src/machines/b.container.test.ts' },
    { layer: 'container', file: 'apps/backend/src/workflows/c.container.test.ts' },
  ];

  it('counts every file a layer will run by area, and each one as it ends, failed or not, ending the layer with its last file', () => {
    const start = planned(files, 0);
    expect(start).toEqual({ container: { files: 3, done: 0, failed: 0, startedAt: 0, areas: { machines: { files: 2, done: 0 }, workflows: { files: 1, done: 0 } } } });
    const one = fileEnded(start, 'container', 'apps/backend/src/machines/a.container.test.ts', false, MIN);
    const two = fileEnded(one, 'container', 'apps/backend/src/workflows/c.container.test.ts', true, 2 * MIN);
    expect(two.container).toEqual({ files: 3, done: 2, failed: 1, startedAt: 0, areas: { machines: { files: 2, done: 1 }, workflows: { files: 1, done: 1 } } });
    expect(fileEnded(two, 'container', 'apps/backend/src/machines/b.container.test.ts', false, 3 * MIN).container?.endedAt).toBe(3 * MIN);
  });

  it('shows each workspace\'s layers, what runs now with its area and time, and how far each area of the running layer is', () => {
    const unit: RunStatus = { pid: 1, checkout: '/c', workspace: 'apps/backend', startedAt: 0, files: {}, layers: fileEnded(planned([{ layer: 'unit', file: 'apps/backend/src/machines/x.test.ts' }], 0), 'unit', 'apps/backend/src/machines/x.test.ts', false, 70_000) };
    const ending = fileEnded(planned(files, 2 * MIN), 'container', 'apps/backend/src/machines/a.container.test.ts', false, 3 * MIN);
    const container: RunStatus = { pid: 2, checkout: '/c', workspace: 'apps/backend', startedAt: 2 * MIN, files: { b: aFile({ file: 'apps/backend/src/machines/b.container.test.ts', startedAt: 3 * MIN }), c: aFile({ file: 'apps/backend/src/workflows/c.container.test.ts', startedAt: 2 * MIN }) }, layers: ending };
    const engine: RunStatus = { pid: 3, checkout: '/c', workspace: 'packages/engine-core', startedAt: 0, files: {}, layers: fileEnded(planned([{ layer: 'unit', file: 'packages/engine-core/src/failures.test.ts' }], 0), 'unit', 'packages/engine-core/src/failures.test.ts', true, 5_000) };
    expect(progressLines([unit, container, engine], 4 * MIN)).toEqual([
      'apps/backend  unit ✓ 1 min · container 1/3',
      '    running  workflows  c.container.test.ts  2 min',
      '    running  machines  b.container.test.ts  1 min',
      '    areas  machines 1/2 · workflows 0/1',
      'packages/engine-core  unit ✗ 1 failed',
    ]);
  });

  it('says each layer once as it ends, where nothing redraws the lines', () => {
    const run = (layers: Record<string, LayerProgress>): RunStatus => ({ pid: 2, checkout: '/c', workspace: 'apps/backend', startedAt: 0, files: {}, layers });
    const two = fileEnded(planned(files.slice(0, 2), 0), 'container', files[0]!.file, false, MIN);
    const ended = fileEnded(two, 'container', files[1]!.file, true, 3 * MIN);
    expect(layerEndings([run(two)], [run(ended)])).toEqual(['apps/backend · container: 2 files in 3 min, 1 failed']);
    expect(layerEndings([run(ended)], [run(ended)])).toEqual([]);
  });
});
