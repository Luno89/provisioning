import { describe, expect, it } from 'vitest';
import type { Ran, RanRange, Reached } from './collect.js';
import type { Graph, Unit } from './graph.js';
import { FAKE, HELP, ran, SAVE, SAVE_CALLS_HELP, site, STORE, STORE_INSERTS, unit } from './code-fixture.js';
import { changedBase, changedLinesIn, codebaseOf, JUDGED_FROM, layerOfRun, runsOf, SHARING, realFromOf, versionsIn } from './v2.js';

const graph: Graph = {
  units: {
    save: unit('save', SAVE, 'save'),
    help: unit('help', HELP, 'help'),
    store: unit('store', STORE, 'store'),
    fake: unit('fake', FAKE, 'fake', { inTest: true }),
    quiet: unit('quiet', HELP, 'quiet', { noBehaviour: true }),
    module: unit('module', HELP, '(module)'),
  },
  edges: [
    SAVE_CALLS_HELP,
    { from: 'save', site: site(SAVE, 3), to: ['store', 'fake'], through: 'interface' },
    { from: 'save', site: site(SAVE, 4), to: ['help'], through: 'temporal' },
    STORE_INSERTS,
  ],
  unresolved: [], unmatched: [], records: [],
};

describe('Koala\'s code as the coupler sees it', () => {
  const IT = 'apps/backend/src/x/y.integration.test.ts';
  const UNIT = 'apps/backend/src/x/y.test.ts';
  const NOTHING: Reached = { programs: [], connected: false, listened: false };
  const run = (testFile: string, reached: Reached, ...helpers: string[]): Ran => ({ testFile, files: Object.fromEntries(helpers.map((file) => [file, [ran(1, 'helper')]])), reached });

  it('places a test by the path it took, never by its file\'s name: one that reached nothing outside its process is unit, renamed or not', () => {
    expect(layerOfRun(run(IT, NOTHING, 'apps/backend/src/platform/lib/settings.ts'))).toBe('unit');
    expect(layerOfRun(run(UNIT, NOTHING, 'apps/backend/src/platform/lib/settings.ts'))).toBe('unit');
    expect(layerOfRun(run('apps/backend/src/x/y.container.test.ts', NOTHING))).toBe('unit');
    expect(layerOfRun(run('tests/v1-live.ts', NOTHING))).toBe('unit');
  });

  it('places a test that started a program, opened a connection or listened as component, the run\'s own real neighbours', () => {
    expect(layerOfRun(run(UNIT, { ...NOTHING, connected: true }))).toBe('component');
    expect(layerOfRun(run(UNIT, { ...NOTHING, listened: true }))).toBe('component');
    expect(layerOfRun(run(UNIT, { ...NOTHING, programs: ['git'] }))).toBe('component');
    expect(layerOfRun(run(IT, { ...NOTHING, programs: ['git'] }))).toBe(layerOfRun(run(UNIT, { ...NOTHING, programs: ['git'] })));
  });

  it('places a test as container when it started real k3s, Docker, Terraform or Temporal, or ran a function of a real thing\'s helper', () => {
    for (const program of ['k3s', 'docker', 'kubectl', 'helm', 'terraform', 'temporal']) expect(layerOfRun(run(UNIT, { ...NOTHING, programs: ['git', program] }))).toBe('container');
    expect(layerOfRun(run(IT, { ...NOTHING, connected: true }, 'apps/backend/src/infrastructure/testing/real-k3s.ts'))).toBe('container');
    expect(layerOfRun(run(IT, { ...NOTHING, connected: true }, 'apps/backend/src/platform/testing/root-services-world.ts'))).toBe('container');
    expect(layerOfRun(run(IT, { ...NOTHING, connected: true }, 'packages/engine-core/testing/temporal-test-env.ts'))).toBe('container');
    expect(layerOfRun({ testFile: IT, files: { 'apps/backend/src/infrastructure/testing/real-k3s.ts': [ran(0, 'helper'), { ...ran(1, ''), start: { line: 1, column: 1 }, end: { line: 1, column: 1 } }] }, reached: { ...NOTHING, connected: true } })).toBe('component');
  });

  it('places a test as contract when it ran a shared contract suite against real pieces, and as unit when the suite held a fake in its own process', () => {
    expect(layerOfRun(run(IT, { ...NOTHING, connected: true }, 'apps/backend/src/files/testing/object-store-contract.ts'))).toBe('contract');
    expect(layerOfRun(run(UNIT, NOTHING, 'apps/backend/src/files/testing/object-store-contract.ts'))).toBe('unit');
  });

  it('takes the layer a run names itself, as the daily run names vm and a shell unit test names unit', () => {
    expect(layerOfRun({ ...run('startup', { ...NOTHING, connected: true }), tags: ['vm'] })).toBe('vm');
    expect(layerOfRun({ ...run('scripts/root-ready.bats', { ...NOTHING, programs: ['bash'] }), tags: ['unit'] })).toBe('unit');
  });

  it('keeps only code with behaviour, sorts each call into logic or composition, and says which test proved which call for real', () => {
    const runs: Ran[] = [
      { testFile: 'apps/backend/src/projects/services/save.test.ts', files: { [SAVE]: [ran(1, 'save')], [HELP]: [ran(1, 'help')], [FAKE]: [ran(1, 'fake')], [STORE]: [ran(0, 'store')] } },
      { testFile: 'apps/backend/src/projects/services/save.integration.test.ts', files: { [SAVE]: [ran(1, 'save')], [STORE]: [ran(1, 'store')] }, reached: { programs: [], connected: true, listened: false } },
    ];

    const codebase = codebaseOf(graph, runsOf(graph, runs), { changed: [HELP] });

    expect(codebase.units.map((one) => one.id).sort()).toEqual(['help', 'save', 'store']);
    expect(codebase.links.map((link) => [link.id, link.kind])).toEqual([
      [`${SAVE}:2`, 'logic'],
      [`${SAVE}:3`, 'composition'],
      [`${SAVE}:4`, 'composition'],
      [`${STORE}:5`, 'dependency'],
    ]);
    expect(codebase.runs).toEqual([
      { test: 'apps/backend/src/projects/services/save.test.ts', layer: 'unit', units: ['help', 'save'], links: [`${SAVE}:2`, `${SAVE}:4`] },
      { test: 'apps/backend/src/projects/services/save.integration.test.ts', layer: 'component', units: ['save', 'store'], links: [`${SAVE}:3`, `${STORE}:5`] },
    ]);
    expect(codebase.changed).toEqual(['help']);
    expect(codebase.links.at(-1)).toEqual({ id: `${STORE}:5`, from: 'store', to: ['pkg:mongodb#Collection.insertOne'], kind: 'dependency', path: ['mongodb', 'users', 'Collection.insertOne'], realFrom: 'component' });
  });

  const WIRE = 'apps/backend/src/x/wiring/x.ts';
  const span = (id: string, name: string, from: number, to: number): Unit => unit(id, WIRE, name, { line: from, ends: { line: to, column: 1 } });
  const lined: Graph = {
    ...graph,
    units: { ...graph.units, wire: span('wire', 'wire', 1, 20), inner: span('inner', 'inner', 5, 7), other: span('other', 'other', 10, 12), next: span('next', 'next', 22, 24), whole: unit('whole', WIRE, '(module)', { line: 1, ends: { line: 30, column: 1 } }) },
  };

  it('counts as changed only the innermost function holding a changed line, and the whole of a file that is new', () => {

    expect(codebaseOf(lined, [], { changed: [], changedLines: { [WIRE]: [[6, 6]] } }).changed).toEqual(['inner']);
    expect(codebaseOf(lined, [], { changed: [], changedLines: { [WIRE]: [[15, 15], [11, 13]] } }).changed).toEqual(['other', 'wire']);
    expect(codebaseOf(lined, [], { changed: [], changedLines: { [WIRE]: [[25, 26]] } }).changed).toEqual([]);
    expect(codebaseOf(lined, [], { changed: [WIRE, HELP], changedLines: { [WIRE]: [[6, 6]] } }).changed).toEqual(['help', 'inner', 'next', 'other', 'wire']);
  });

  it('counts a removal as changing only the innermost function that holds the lines on both sides of it, never the next function\'s first line', () => {
    const removedAfter = (line: number): string[] => codebaseOf(lined, [], { changed: [], removedAfter: { [WIRE]: [line] } }).changed;

    expect(removedAfter(5)).toEqual(['inner']);
    expect(removedAfter(4)).toEqual(['wire']);
    expect(removedAfter(12)).toEqual(['wire']);
    expect(removedAfter(21)).toEqual([]);
    expect(removedAfter(20)).toEqual([]);
  });

  it('marks as wiring what puts a process together: an area\'s wiring folder and each process\'s entry, and nothing else', () => {
    const at = (file: string): Graph => ({ ...graph, units: { one: unit('one', file, 'one') } });
    const assembles = (file: string): boolean | undefined => codebaseOf(at(file), [], { changed: [] }).units[0]?.assembles;

    expect(assembles('apps/backend/src/instances/wiring/instances.ts')).toBe(true);
    expect(assembles('apps/backend/src/index.ts')).toBe(true);
    expect(assembles('apps/local-agent/src/index.ts')).toBe(true);
    expect(assembles('apps/local-agent/src/agent-work.ts')).toBe(true);
    expect(assembles('apps/backend/src/instances/routes/oidc-provider.ts')).toBeUndefined();
    expect(assembles('apps/local-agent/src/koala-access.ts')).toBeUndefined();
  });

  it('reads the lines a diff changed in each file, a file new since as whole, and a removal as the line it came after', () => {
    const diff = [
      'diff --git a/apps/x.ts b/apps/x.ts',
      '--- a/apps/x.ts',
      '+++ b/apps/x.ts',
      '@@ -3 +3 @@ export function x() {',
      '@@ -10,2 +10,4 @@',
      '@@ -20,3 +21,0 @@',
      'diff --git a/apps/new.ts b/apps/new.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/apps/new.ts',
      '@@ -0,0 +1,9 @@',
      'diff --git a/apps/gone.ts b/apps/gone.ts',
      '--- a/apps/gone.ts',
      '+++ /dev/null',
      '@@ -1,4 +0,0 @@',
    ].join('\n');
    expect(changedLinesIn(diff)).toEqual({ whole: ['apps/new.ts'], lines: { 'apps/x.ts': [[3, 3], [10, 13]] }, removedAfter: { 'apps/x.ts': [21] } });
  });

  it('carries what each run says of itself, its stale functions and the versions it ran, and weighs the risk by history', () => {
    const SAVE_TEST = 'apps/backend/src/projects/services/save.test.ts';
    const runs: Ran[] = [{ testFile: SAVE_TEST, files: { [SAVE]: [ran(1, 'save')], [HELP]: [ran(1, 'help')], [STORE]: [ran(1, 'store')] } }];
    const [run] = runsOf(graph, runs);

    const codebase = codebaseOf(graph, [{ ...run!, expired: ['store'], versions: { mongodb: '6.10.0' } }], {
      changed: [],
      versions: { mongodb: '6.12.0' },
      churn: { [SAVE]: 4 },
      failures: { [SAVE_TEST]: 2 },
    });

    expect(codebase.runs[0]).toMatchObject({ expired: ['store'], versions: { mongodb: '6.10.0' } });
    expect(codebase.versions).toEqual({ mongodb: '6.12.0' });
    expect(codebase.history).toEqual({ changes: { save: 4 }, failures: { help: 2, save: 2, store: 2 } });
  });

  it('weighs a sibling\'s proof mostly by sharing its client and connection, as one working call shows the rest can work at the same version', () => {
    expect(SHARING.service).toBeGreaterThan(SHARING.resource + SHARING.operation);
  });

  it('reads each dependency\'s installed version from the lockfile, leaving out Node\'s own modules and what is not installed', () => {
    const lock = JSON.stringify({ packages: { 'node_modules/mongodb': { version: '6.12.0' }, 'node_modules/@temporalio/client': { version: '1.13.1' }, 'node_modules/yaml': { version: '2.9.0' } } });

    expect(versionsIn(lock, ['mongodb', '@temporalio/client', 'node:child_process', 'minio'])).toEqual({ mongodb: '6.12.0', '@temporalio/client': '1.13.1' });
  });

  it('says which function each function is written inside, the nearest one and never the module', () => {
    const nested: Graph = { ...graph, units: {
      module: unit('module', STORE, '(module)', { start: 0, end: 900 }),
      store: unit('store', STORE, 'store', { start: 10, end: 400 }),
      read: unit('read', STORE, '(anonymous)', { start: 50, end: 300 }),
      mapped: unit('mapped', STORE, '(anonymous)', { start: 100, end: 120 }),
      help: unit('help', HELP, 'help', { start: 100, end: 120 }),
    } };

    expect(Object.fromEntries(codebaseOf(nested, [], { changed: [] }).units.map((one) => [one.id, one.within]))).toEqual({ store: undefined, read: 'store', mapped: 'read', help: undefined });
  });

  it('gives two calls at the same spot of a line ids of their own', () => {
    const twice: Graph = { ...graph, edges: [
      { from: 'save', site: site(SAVE, 2), to: ['help'], through: 'call' },
      { from: 'save', site: site(SAVE, 2), to: ['store'], through: 'call' },
    ] };

    expect(codebaseOf(twice, [], { changed: [] }).links.map((link) => link.id)).toEqual([`${SAVE}:2:5`, `${SAVE}:2:5#2`]);
  });

  it('gives a call into a dependency whose failure is handled where it is made a failure link of its own, proven only when a run entered that handler', () => {
    const handled: Graph = { ...graph, edges: [{ from: 'store', site: site(STORE, 5), to: ['pkg:mongodb#Collection.insertOne'], through: 'dependency', path: ['mongodb', 'users', 'Collection.insertOne'], handler: { line: 6, endLine: 8 } }] };
    const ranges = (handlerCount: number): RanRange[] => [ran(1, 'store'), { start: { line: 6, column: 3 }, end: { line: 8, column: 4 }, count: handlerCount }];
    const runs: Ran[] = [
      { testFile: 'apps/backend/src/platform/lib/store.integration.test.ts', files: { [STORE]: ranges(0) } },
      { testFile: 'apps/backend/src/platform/lib/store-down.integration.test.ts', files: { [STORE]: ranges(2) } },
    ];

    const codebase = codebaseOf(handled, runsOf(handled, runs), { changed: [] });

    expect(codebase.links.map((link) => [link.id, link.kind, link.path])).toEqual([
      [`${STORE}:5`, 'dependency', ['mongodb', 'users', 'Collection.insertOne']],
      [`${STORE}:5!fails`, 'dependency', ['mongodb!fails', 'users', 'Collection.insertOne']],
    ]);
    expect(codebase.runs.map((run) => run.links)).toEqual([[`${STORE}:5`], [`${STORE}:5`, `${STORE}:5!fails`]]);
  });

  it('names the lowest layer each package Koala did not write is real at: a service where a call reaches something outside Koala, any other library at unit', () => {
    expect(realFromOf('mongodb')).toBe('component');
    expect(['@temporalio/client', '@temporalio/proto', '@temporalio/workflow', 'axios'].map(realFromOf)).toEqual(['component', 'component', 'unit', 'unit']);
    expect(realFromOf('@opentelemetry/exporter-trace-otlp-http')).toBe('component');
    expect(realFromOf('minio')).toBe('container');
    expect(['yaml', 'jose', 're2js', 'protobufjs'].map(realFromOf)).toEqual(['unit', 'unit', 'unit', 'unit']);
  });
});

describe('what counts as changed when the coupler judges', () => {
  it('is what changed since the last shipped commit, once ship has pushed past the pyramid\'s start', () => {
    expect(changedBase({ shipped: 'abc', startShipped: true })).toBe('abc');
  });

  it('is what changed since the pyramid started, while the last shipped commit is older', () => {
    expect(changedBase({ shipped: 'abc', startShipped: false })).toBe(JUDGED_FROM);
  });
});
