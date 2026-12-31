import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { site, unit } from './code-fixture.js';
import { buildGraph, type Graph, type Unit } from './graph.js';
import { filesToRerun, gatherChange, ranLine, rerunWithReaders, testsReaching, testsToRerun, type Change } from './impact.js';

const MODULE = { start: { line: 1, column: 1 }, end: { line: 1, column: 1 }, count: 1, fn: '' };
const fn = (name: string, from: number, to: number, count: number) => ({ start: { line: from, column: 1 }, end: { line: to, column: 2 }, count, fn: name });

const SERVICE = 'apps/backend/src/a/Service.ts';
const LIB = 'apps/backend/src/a/lib.ts';
const HELPER = 'apps/backend/src/a/testing/helper.ts';
const CALLS = 'apps/backend/src/a/calls.test.ts';
const LOADS = 'apps/backend/src/b/loads.test.ts';
const OTHER = 'apps/backend/src/b/Other.test.ts';
const UNHELD = 'apps/frontend/src/x/Page.integration.test.tsx';

const spans = (id: string, file: string, name: string, from: number, to: number, extra: Partial<Unit> = {}): Unit => unit(id, file, name, { line: from, ends: { line: to, column: 1 }, ...extra });
const graph: Graph = {
  units: {
    module: spans('module', SERVICE, '(module)', 1, 20),
    used: spans('used', SERVICE, 'used', 3, 9),
    inner: spans('inner', SERVICE, '(anonymous)', 5, 6),
    unused: spans('unused', SERVICE, 'unused', 11, 14),
    lib: spans('lib', LIB, 'lib', 1, 5),
    helper: spans('helper', HELPER, 'helper', 1, 4, { inTest: true }),
    calls: spans('calls', CALLS, '(anonymous)', 3, 6, { inTest: true }),
    loads: spans('loads', LOADS, '(anonymous)', 3, 6, { inTest: true }),
    other: spans('other', OTHER, '(anonymous)', 3, 6, { inTest: true }),
  },
  edges: [
    { from: 'calls', site: site(CALLS, 4), to: ['used'], through: 'call' },
    { from: 'used', site: site(SERVICE, 4), to: ['lib'], through: 'call' },
    { from: 'loads', site: site(LOADS, 4), to: ['helper'], through: 'call' },
    { from: 'helper', site: site(HELPER, 2), to: ['unused'], through: 'call' },
  ],
  unresolved: [], unmatched: [], records: [],
};
const tests = [CALLS, LOADS, OTHER, UNHELD];
const none: Change = { whole: [], lines: {}, removedAfter: {} };
const lines = (file: string, ...changed: Array<[number, number]>): Change => ({ ...none, lines: { [file]: changed } });

describe('which tests a change can affect, found by references in the code', () => {
  it('runs every test whose code reaches a changed function, through the functions and test helpers between, and a changed test, and nothing else', () => {
    expect(testsToRerun(graph, { ...none, whole: [LIB, OTHER] }, tests)).toEqual({ full: false, tests: [CALLS, OTHER], unheld: [UNHELD] });
    expect(testsToRerun(graph, lines(SERVICE, [12, 12]), tests)).toEqual({ full: false, tests: [LOADS], unheld: [UNHELD] });
  });

  it('names the test files the code graph does not hold, which references cannot say a change reaches', () => {
    expect(testsToRerun(graph, lines(LIB, [2, 2]), tests)).toMatchObject({ unheld: [UNHELD] });
  });

  it('runs again, for a changed shell script, the tier test files that run it or a script that runs it, through code and helpers between, and the rest as before', () => {
    const SCRIPT = 'scripts/root-node/root-ready.sh';
    const UPDATE = 'scripts/root-node/update.sh';
    const TEST_HELPER = 'tests/lib/lab-root.ts';
    const named: Record<string, string[]> = {
      'root-ready.sh': [SCRIPT, UPDATE, 'scripts/root-node/tests/root-ready.bats', OTHER, 'docs/runbook.md'],
      'update.sh': [UPDATE, LIB, TEST_HELPER, 'scripts/root-node/tests/update.bats'],
    };
    const read = (file: string): string => (file === UPDATE ? 'source "$HERE/root-ready.sh"\n' : "spawnSync('bash', ['scripts/root-node/update.sh']);\n");
    const shell = { referencing: (literal: string) => named[literal] ?? [], read, importers:(helpers: readonly string[]) => (helpers.includes(TEST_HELPER) ? [LOADS] : []), naming: () => [], using: () => none, configured: () => [] };
    expect(rerunWithReaders(graph, { ...none, whole: [SCRIPT] }, tests, shell)).toEqual({ full: false, tests: [CALLS, LOADS, OTHER].sort(), unheld: [] });
    expect(rerunWithReaders(graph, { ...none, whole: [SCRIPT, LIB] }, tests, shell)).toEqual({ full: false, tests: [CALLS, LOADS, OTHER].sort(), unheld: [] });
    expect(rerunWithReaders(graph, { ...none, whole: ['scripts/root-node/bats-only.sh'] }, tests, { ...shell, referencing: (literal) => (literal === 'bats-only.sh' ? ['scripts/root-node/tests/bats-only.bats'] : []) })).toEqual({ full: false, tests: [], unheld: [] });
    expect(rerunWithReaders(graph, { ...none, whole: ['scripts/lonely.sh'] }, tests, shell)).toEqual({ full: true, because: 'scripts/lonely.sh, which no test runs' });
    expect(rerunWithReaders(graph, { ...none, whole: ['scripts/setup.sh'] }, tests, { ...shell, read: () => "spawnSync('bash', ['scripts/setup.sh']);\n", referencing: (literal) => (literal === 'setup.sh' ? ['apps/backend/vitest.config.ts', 'scripts/tests/setup.bats'] : []) })).toEqual({ full: true, because: 'scripts/setup.sh, which apps/backend/vitest.config.ts runs, a file the coupler\'s plan cannot follow' });
    const npmRun: Record<string, string[]> = { 'setup.sh': ['package.json', 'scripts/tests/setup.bats'], 'npm run setup': [OTHER, 'docs/runbook.md'] };
    const packageJson = (file: string): string => (file === 'package.json' ? JSON.stringify({ scripts: { setup: 'bash scripts/setup.sh', lint: 'eslint .' } }) : read(file));
    expect(rerunWithReaders(graph, { ...none, whole: ['scripts/setup.sh'] }, tests, { ...shell, referencing: (literal) => npmRun[literal] ?? [], read: packageJson })).toEqual({ full: false, tests: [OTHER], unheld: [] });
    expect(rerunWithReaders(graph, { ...none, whole: ['charts/instance/values.yaml', SCRIPT] }, tests, shell)).toEqual({ full: false, tests: [CALLS, LOADS, OTHER].sort(), unheld: [] });
  });

  it('runs again, for a changed file the code graph does not hold, only the tier test files that read it, by its path, its name or a folder of it, through what runs them', () => {
    const TEMPLATE = 'charts/instance/templates/temporal.yaml';
    const named: Record<string, string[]> = {
      'charts/instance': [LIB, 'scripts/dev.sh', 'scripts/by-hand.sh', 'docs/runbook.md', 'tests/coupling/untested.json', 'tests/release-live.ts', '.github/workflows/release.yml'],
      'dev.sh': ['package.json'],
      'npm run dev': [OTHER, 'CLAUDE.md', 'tests/coupling/live.ts', 'tests/lib/starts-dev.ts'],
      'release.yml': [UNHELD],
      'tests/lib/helpers.ts': ['tests/lib/runs-helpers.ts'],
    };
    const texts: Record<string, string> = {
      'package.json': JSON.stringify({ scripts: { dev: 'bash scripts/dev.sh' } }),
      'tests/coupling/live.ts': "throw new Error('start it with COUPLING_LIVE=1 npm run dev');\n",
      'tests/lib/starts-dev.ts': "spawnSync('npm', ['run', 'dev']);\n",
    };
    const read = (file: string): string => texts[file] ?? '';
    const shell = { referencing: (literal: string) => named[literal] ?? [], read, importers: (helpers: readonly string[]) => [...(helpers.includes('tests/lib/helpers.ts') ? [LOADS] : []), ...(helpers.includes('tests/lib/starts-dev.ts') ? [UNHELD] : [])], naming: () => [], using: () => none, configured: () => [] };
    expect(rerunWithReaders(graph, { ...none, whole: [TEMPLATE] }, tests, shell)).toEqual({ full: false, tests: [CALLS, OTHER, UNHELD].sort(), unheld: [] });
    expect(rerunWithReaders(graph, { ...none, whole: [TEMPLATE] }, tests, { ...shell, referencing: (literal: string) => (literal === 'release.yml' ? [] : named[literal] ?? []) })).toEqual({ full: false, tests: [CALLS, OTHER, UNHELD].sort(), unheld: [] });
    expect(rerunWithReaders(graph, lines('tests/lib/helpers.ts', [1, 1]), tests, shell)).toEqual({ full: false, tests: [LOADS], unheld: [], why: { [LOADS]: [{ changed: 'tests/lib/helpers.ts', by: 'import' }] } });
    expect(rerunWithReaders(graph, { ...none, whole: ['charts/instance/nobody-reads.yaml'] }, tests, { ...shell, referencing: () => [] })).toEqual({ full: false, tests: [], unheld: [] });
  });

  it('runs again, for a changed live suite, only the tier test files that read every live suite, never the rest', () => {
    const named: Record<string, string[]> = { "'-live.ts'": [LOADS, 'tests/lib/gates.ts'], 'release-live.ts': [OTHER, 'package.json'], 'tests/release-live.ts': [OTHER, 'package.json'] };
    const shell = { referencing: (literal: string) => named[literal] ?? [], read: () => '', importers: () => [CALLS], naming: () => [], using: () => none, configured: () => [] };
    expect(rerunWithReaders(graph, lines('tests/release-live.ts', [3, 3]), tests, shell)).toEqual({ full: false, tests: [LOADS], unheld: [] });
  });

  it('runs everything when something references cannot see changed, saying what', () => {
    expect(testsToRerun(graph, lines('apps/backend/vitest.config.ts', [1, 1]), tests)).toEqual({ full: true, because: 'apps/backend/vitest.config.ts' });
    expect(testsToRerun(graph, { ...none, whole: ['charts/instance/values.yaml'] }, tests)).toEqual({ full: true, because: 'charts/instance/values.yaml' });
    expect(testsToRerun(graph, lines('tests/coupling/collect.ts', [1, 1]), tests)).toEqual({ full: true, because: 'tests/coupling/collect.ts' });
    expect(testsToRerun(graph, lines('tests/lib/helpers.ts', [1, 1]), tests)).toEqual({ full: true, because: 'tests/lib/helpers.ts, code the graph does not hold' });
  });

  it('leaves out what no test can read', () => {
    expect(testsToRerun(graph, { ...none, whole: ['docs/runbook.md'] }, tests)).toEqual({ full: false, tests: [], unheld: [UNHELD] });
  });

  it('hands the plan only what the gather reads, so a change to configuration only another step reads reaches no test file', () => {
    const config = { whole: ['.gitleaksignore'], lines: { 'apps/backend/eslint.config.js': [[1, 1] as const], [LIB]: [[2, 2] as const] }, removedAfter: { '.vscode/settings.json': [3] } };
    expect(gatherChange(config)).toEqual({ whole: [], lines: { [LIB]: [[2, 2]] }, removedAfter: {} });
    expect(testsToRerun(graph, gatherChange({ ...none, whole: ['.gitleaksignore', '.github/workflows/release.yml'] }), tests)).toEqual({ full: true, because: '.github/workflows/release.yml' });
    expect(testsToRerun(graph, gatherChange({ ...none, whole: ['.gitleaksignore'] }), tests)).toEqual({ full: false, tests: [], unheld: [] });
  });

  it('hands the plan no ledger file, which a gate writes after its run and no test file reads', () => {
    const ledgers = { ...none, whole: ['tests/last-passed.json', 'tests/test-failures.json', 'tests/coupling/untested.json', 'tests/copies/baseline.json'], lines: { 'tests/LAST-PASSED.md': [[1, 1] as const] } };
    expect(gatherChange(ledgers)).toEqual(none);
    expect(testsToRerun(graph, gatherChange(ledgers), tests)).toEqual({ full: false, tests: [], unheld: [] });
  });

  it('runs again the test files a change reaches and every one the graph does not hold, out of all of them, or all of them naming what forced it', () => {
    expect(filesToRerun(testsToRerun(graph, { ...none, whole: [LIB, OTHER] }, tests), tests.length, [])).toEqual({ full: false, files: [CALLS, OTHER, UNHELD].sort(), of: 4 });
    expect(filesToRerun(testsToRerun(graph, { ...none, whole: ['docs/runbook.md'] }, tests), tests.length, [])).toEqual({ full: false, files: [UNHELD], of: 4 });
    expect(filesToRerun(testsToRerun(graph, { ...none, whole: [] }, tests), tests.length, [OTHER])).toEqual({ full: false, files: [OTHER], of: 4 });
    expect(filesToRerun(testsToRerun(graph, { ...none, whole: [LIB] }, tests), tests.length, [OTHER])).toEqual({ full: false, files: [CALLS, OTHER, UNHELD].sort(), of: 4 });
    expect(filesToRerun({ full: true, because: 'charts/instance/values.yaml' }, tests.length, [])).toEqual({ full: true, because: 'the coupler\'s plan runs every tier test file for charts/instance/values.yaml' });
  });
});

describe('which functions a changed line is in', () => {
  it('takes every function holding a changed line, the innermost and those around it', () => {
    expect(testsToRerun(graph, lines(SERVICE, [5, 5]), tests)).toMatchObject({ tests: [CALLS] });
  });

  it('runs nobody for a change inside a function no test reaches', () => {
    const unreached: Graph = { ...graph, edges: graph.edges.filter((edge) => edge.from !== 'helper') };
    expect(testsToRerun(unreached, lines(SERVICE, [12, 12]), tests)).toMatchObject({ tests: [] });
  });

  it('takes a removal as changing the functions holding the lines on both sides of it', () => {
    expect(testsToRerun(graph, { ...none, removedAfter: { [SERVICE]: [12] } }, tests)).toMatchObject({ tests: [LOADS] });
    expect(testsToRerun(graph, { ...none, removedAfter: { [SERVICE]: [9] } }, tests)).toMatchObject({ tests: [CALLS, LOADS] });
  });

  it('takes a change outside any function as changing every function in the file', () => {
    expect(testsToRerun(graph, lines(SERVICE, [1, 1]), tests)).toMatchObject({ tests: [CALLS, LOADS] });
  });
});

describe('a change in real code, traced by its references', () => {
  const FIXTURE = join(import.meta.dirname, 'fixture-proofs');
  const fixture = buildGraph({ projects: [{ tsconfig: join(FIXTURE, 'tsconfig.json'), owns: () => true }], root: FIXTURE, calledFrom: () => true, withinFiles: true });
  const own = ['src/order.test.ts', 'src/stock.test.ts'];

  it('runs the test that calls the changed function through its caller, and not the one that never reaches it', () => {
    expect(testsToRerun(fixture, lines('src/price.ts', [2, 2]), own)).toEqual({ full: false, tests: ['src/order.test.ts'], unheld: [] });
    expect(testsToRerun(fixture, lines('src/count.ts', [2, 2]), own)).toEqual({ full: false, tests: ['src/stock.test.ts'], unheld: [] });
  });

  it('finds the tests that reach one named function, from that function alone', () => {
    const named = (file: string) => Object.values(fixture.units).filter((one) => one.file === file && one.name !== '(module)').map((one) => one.id);
    expect(testsReaching(fixture, named('src/price.ts'), own)).toEqual(['src/order.test.ts']);
    expect(testsReaching(fixture, named('src/count.ts'), own)).toEqual(['src/stock.test.ts']);
  });
});

describe('which tests reach a function', () => {
  it('walks from the function to every caller up to the test files, never from the functions around it', () => {
    expect(testsReaching(graph, ['lib'], tests)).toEqual([CALLS]);
    expect(testsReaching(graph, ['unused'], tests)).toEqual([LOADS]);
    expect(testsReaching(graph, ['inner'], tests)).toEqual([]);
  });
});

describe('which lines a test ran', () => {
  const calls = [MODULE, fn('used', 3, 9, 2), fn('inner', 5, 6, 0), fn('unused', 11, 14, 0)];

  it('takes the innermost function, so a line in a callback never called did not run', () => {
    expect(ranLine(calls, 5)).toBe(false);
    expect(ranLine(calls, 7)).toBe(true);
  });

  it('takes a line inside a block that never ran, such as a function V8 counts only as its parent\'s block, as not run', () => {
    const wired = [MODULE, fn('make', 3, 12, 1), { start: { line: 4, column: 20 }, end: { line: 11, column: 2 }, count: 0 }];
    expect(ranLine(wired, 7)).toBe(false);
    expect(ranLine(wired, 4)).toBe(true);
    expect(ranLine(wired, 12)).toBe(true);
  });
});
