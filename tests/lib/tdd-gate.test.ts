import { describe, expect, it } from 'vitest';
import { commitVerdict, editVerdict, importersOf, importsOf, kindOf, reExportsOnly, runnable, runnersOf, runsFrom, siblingTests, startsClusters, vitestOf, type CommitFacts, type GateState } from './tdd-gate.js';

const HEAD = 'abc123';

describe('what counts as source, a test, or neither', () => {
  it('holds code under the workspaces, scripts and the chart to red-green', () => {
    for (const path of ['apps/backend/src/machines/services/KoalaInstalls.ts', 'packages/provision/src/chart.ts', 'apps/frontend/src/features/machines/components/MachinesPage.tsx', 'scripts/ci-tools.sh', 'charts/instance/templates/app.yaml', 'tests/lib/gates.ts', 'packages/cdktf-infra/constructs/vllm.ts']) {
      expect(kindOf(path), path).toBe('source');
    }
  });

  it('knows a test file and the helpers tests are built from', () => {
    for (const path of ['apps/backend/src/machines/services/KoalaInstalls.test.ts', 'apps/backend/src/machines/wiring/sides.integration.test.ts', 'apps/backend/src/workflows/StoredFilesWorkflow.real-temporal.test.ts', 'apps/frontend/src/features/machines/components/MyMachines.test.tsx', 'apps/backend/src/machines/testing/wiring-world.ts', 'apps/frontend/src/test/backend/machines.ts', 'tests/coupling/fixture-temporal/workflows.ts', 'tests/restore-live.ts', 'scripts/root-node/tests/root-ready.bats', 'scripts/machine/tests/machine.bats']) {
      expect(kindOf(path), path).toBe('test');
    }
  });

  it('leaves plans, docs, settings, data and the decisions register, its answers and its v1 steps alone', () => {
    for (const path of ['CLAUDE.md', 'docs/runbook.md', 'tests/alignment/decisions.ts', 'tests/alignment/answers.ts', 'tests/alignment/v1-flows.ts', 'tests/coupling/baseline.json', 'dependencies.pins.json', '.claude/settings.json', 'package-lock.json']) {
      expect(kindOf(path), path).toBe('other');
    }
  });
});

describe('editing source before a test has been seen failing', () => {
  const none: GateState | undefined = undefined;

  it('lets the edit through once this change has been red', () => {
    expect(editVerdict({ head: HEAD, red: { tests: ['a.test.ts'], at: 't' } }, HEAD, [], undefined)).toEqual({ allow: true });
  });

  it('refuses when no test was written or changed for this change', () => {
    const verdict = editVerdict(none, HEAD, [], undefined);
    expect(verdict.allow).toBe(false);
    expect(verdict.allow === false && verdict.why).toMatch(/write the failing test first/);
  });

  it('refuses when the new tests already pass, since they cannot show the change is missing', () => {
    const verdict = editVerdict(none, HEAD, ['x.test.ts'], { passed: true, output: 'Tests  3 passed' });
    expect(verdict.allow).toBe(false);
    expect(verdict.allow === false && verdict.why).toMatch(/make it fail first/);
  });

  it('records red and lets the edit through when the new tests fail', () => {
    expect(editVerdict(none, HEAD, ['x.test.ts'], { passed: false, output: 'FAIL x.test.ts' })).toEqual({ allow: true, red: { tests: ['x.test.ts'] } });
  });

  it('does not count red seen before the last commit', () => {
    const verdict = editVerdict({ head: 'older', red: { tests: ['a.test.ts'], at: 't' } }, HEAD, [], undefined);
    expect(verdict.allow).toBe(false);
  });
});

describe('editing source when a changed test needs a cluster', () => {
  const none = undefined;

  it('knows the tests whose layer starts clusters from those that run in a process', () => {
    expect(['a.dependency.test.ts', 'a.container.test.ts', 'a.integration.test.ts', 'a.real-minio.test.ts'].filter(startsClusters)).toHaveLength(4);
    expect(['a.test.ts', 'a.component.test.ts', 'a.contract.test.tsx', 'scripts/tests/a.bats'].filter(startsClusters)).toEqual([]);
  });

  it('lets the edit through on a cluster test it did not run, and keeps that it was not seen failing', () => {
    expect(editVerdict(none, 'abc', ['x.integration.test.ts'], undefined, ['x.integration.test.ts'])).toEqual({ allow: true, red: { tests: ['x.integration.test.ts'], unseen: ['x.integration.test.ts'] } });
    expect(editVerdict(none, 'abc', ['x.test.ts', 'x.container.test.ts'], { passed: true, output: '' }, ['x.container.test.ts'])).toEqual({ allow: true, red: { tests: ['x.test.ts', 'x.container.test.ts'], unseen: ['x.container.test.ts'] } });
  });

  it('says nothing went unseen once a quick test failed', () => {
    expect(editVerdict(none, 'abc', ['x.test.ts', 'x.container.test.ts'], { passed: false, output: 'FAIL' }, ['x.container.test.ts'])).toEqual({ allow: true, red: { tests: ['x.test.ts', 'x.container.test.ts'] } });
  });
});

describe('committing source', () => {
  const red: GateState = { head: HEAD, red: { tests: ['x.test.ts'], at: 't' } };
  const PASSED = { passed: true, output: '' };
  const FAILED = { passed: false, output: 'FAIL x.test.ts > it' };
  const verdictOf = (over: Partial<CommitFacts>) => commitVerdict({ state: undefined, head: HEAD, source: ['a.ts'], removalsOnly: false, changedTests: ['x.test.ts'], siblings: [], run: PASSED, ...over });
  const refusal = (over: Partial<CommitFacts>): string => {
    const verdict = verdictOf(over);
    if (verdict.allow) throw new Error('the gate let it through');
    return verdict.why;
  };
  const REMOVAL: Partial<CommitFacts> = { shrinks: true, newTests: [] };

  it('lets a commit with no source through untouched', () => {
    expect(verdictOf({ source: [], changedTests: [], run: undefined })).toEqual({ allow: true });
  });

  it('lets a commit that only removes code through', () => {
    expect(verdictOf({ removalsOnly: true, changedTests: [], run: undefined })).toEqual({ allow: true });
  });

  it('refuses a new test that was never seen failing', () => {
    expect(refusal({})).toMatch(/never seen failing/);
  });

  it('refuses until the change\'s tests pass', () => {
    expect(refusal({ state: red, run: FAILED })).toMatch(/FAIL x\.test\.ts/);
  });

  it('lets red then green through', () => {
    expect(verdictOf({ state: red })).toEqual({ allow: true });
  });

  it('lets a refactor through when the touched code\'s own tests pass', () => {
    expect(verdictOf({ changedTests: [], siblings: ['a.test.ts'] })).toEqual({ allow: true });
  });

  it('lets a removal through once the tests it trimmed pass, since a test that only lost cases has nothing to fail on first', () => {
    expect(verdictOf(REMOVAL)).toEqual({ allow: true });
  });

  it('refuses a removal whose trimmed tests do not pass', () => {
    expect(refusal({ ...REMOVAL, run: FAILED })).toMatch(/FAIL x\.test\.ts/);
  });

  it('runs a checkout\'s tests with that checkout\'s own vitest, so a worktree never loads a second copy of its libraries, and the gate\'s own only where the checkout has none', () => {
    const worktree = '/code/.claude/worktrees/w';
    expect(vitestOf(worktree, '/code', (path) => path === `${worktree}/node_modules/.bin/vitest`)).toBe(`${worktree}/node_modules/.bin/vitest`);
    expect(vitestOf('/tmp/a-repo', '/code', () => false)).toBe('/code/node_modules/.bin/vitest');
  });

  it('names the failing tests when other workspaces\' passing runs come after them', () => {
    const output = ['FAIL |integration| src/a.integration.test.ts > keeps it', '× keeps it 12ms', ...Array.from({ length: 40 }, (_, at) => `passing line ${at}`)].join('\n');
    expect(refusal({ ...REMOVAL, run: { passed: false, output } })).toMatch(/FAIL \|integration\| src\/a\.integration\.test\.ts > keeps it/);
  });

  it('still holds a removal that brings a new test file to red first', () => {
    expect(refusal({ shrinks: true, newTests: ['y.test.ts'], changedTests: ['x.test.ts', 'y.test.ts'] })).toMatch(/never seen failing/);
  });

  it('refuses a change to code that no test is next to and no test was written for', () => {
    expect(refusal({ changedTests: [], run: undefined })).toMatch(/no test/);
  });
});

describe('the tests that sit next to a file', () => {
  it('finds a file\'s own unit and integration tests among those that exist', () => {
    const exists = new Set(['apps/backend/src/a/b.test.ts', 'apps/backend/src/a/b.integration.test.ts', 'apps/backend/src/a/c.test.ts']);
    expect(siblingTests('apps/backend/src/a/b.ts', (path) => exists.has(path))).toEqual(['apps/backend/src/a/b.test.ts', 'apps/backend/src/a/b.integration.test.ts']);
    expect(siblingTests('apps/backend/src/c/d.ts', (path) => ['apps/backend/src/c/d.component.test.ts', 'apps/backend/src/c/d.container.test.ts'].includes(path))).toEqual(['apps/backend/src/c/d.component.test.ts', 'apps/backend/src/c/d.container.test.ts']);
    expect(siblingTests('apps/frontend/src/X.tsx', () => false)).toEqual([]);
  });
});

describe('the test files that run a changed test', () => {
  it('reads the files a file imports by relative path, as the paths they may be in this checkout', () => {
    const text = "import { a } from './a.js';\nimport type { B } from '../b/b.js';\nimport { c } from '@koala/c';\nexport { d } from './d';\nawait import('./e.ts');\n";
    expect(importsOf('apps/backend/src/x/y.test.ts', text)).toEqual([
      ['apps/backend/src/x/a.ts', 'apps/backend/src/x/a.tsx'],
      ['apps/backend/src/b/b.ts', 'apps/backend/src/b/b.tsx'],
      ['apps/backend/src/x/d.ts', 'apps/backend/src/x/d.tsx', 'apps/backend/src/x/d/index.ts', 'apps/backend/src/x/d/index.tsx'],
      ['apps/backend/src/x/e.ts'],
    ]);
  });

  it('counts a changed test file as itself, and a changed shared suite or helper through every test file that imports it, through other helpers too', () => {
    const imports = new Map<string, string[][]>([
      ['apps/backend/src/r/S.test.ts', [['apps/backend/src/r/testing/behaviour.ts']]],
      ['apps/backend/src/r/S.integration.test.ts', [['apps/backend/src/r/testing/behaviour.ts']]],
      ['apps/backend/src/r/testing/behaviour.ts', [['apps/backend/src/r/testing/world.ts', 'apps/backend/src/r/testing/world.tsx']]],
      ['apps/backend/src/q/Q.test.ts', [['apps/backend/src/r/testing/world.ts']]],
      ['apps/backend/src/q/Other.test.ts', [['apps/backend/src/q/Q.ts']]],
    ]);
    expect(runnersOf(['apps/backend/src/r/testing/behaviour.ts', 'apps/backend/src/q/Other.test.ts'], imports)).toEqual(['apps/backend/src/r/S.test.ts', 'apps/backend/src/r/S.integration.test.ts', 'apps/backend/src/q/Other.test.ts']);
    expect(runnersOf(['apps/backend/src/r/testing/world.ts'], imports)).toEqual(['apps/backend/src/q/Q.test.ts', 'apps/backend/src/r/S.test.ts', 'apps/backend/src/r/S.integration.test.ts']);
    expect(runnersOf(['apps/backend/src/r/testing/unused.ts'], imports)).toEqual([]);
  });
});

describe('a file that only passes on what others export', () => {
  it('knows a file whose every statement re-exports another file, types and stars included', () => {
    expect(reExportsOnly("export { a, b } from './a.js';\nexport type { C } from './c.js';\nexport * from './d.js';\nexport * as e from './e.js';\nexport {\n  f,\n  g,\n} from './f.js';\n")).toBe(true);
  });

  it('does not count a file that declares, imports or runs anything of its own, nor an empty one', () => {
    expect(reExportsOnly("export { a } from './a.js';\nexport const b = 1;\n")).toBe(false);
    expect(reExportsOnly("import { a } from './a.js';\nexport { a };\n")).toBe(false);
    expect(reExportsOnly("export { a } from './a.js';\nstart();\n")).toBe(false);
    expect(reExportsOnly('')).toBe(false);
  });

  it('finds the files that import a file directly, never itself or a test', () => {
    const imports = new Map<string, string[][]>([
      ['apps/backend/src/x/one.ts', [['apps/backend/src/p/index.ts', 'apps/backend/src/p/index.tsx']]],
      ['apps/backend/src/x/two.ts', [['apps/backend/src/x/one.ts'], ['apps/backend/src/p.ts', 'apps/backend/src/p/index.ts']]],
      ['apps/backend/src/x/three.ts', [['apps/backend/src/x/one.ts']]],
      ['apps/backend/src/x/one.test.ts', [['apps/backend/src/p/index.ts']]],
    ]);
    expect(importersOf('apps/backend/src/p/index.ts', imports)).toEqual(['apps/backend/src/x/one.ts', 'apps/backend/src/x/two.ts']);
  });
});

describe('where a test is run from', () => {
  it('runs a test under tests/ through the backend, whose config holds the layers and their guards', () => {
    expect(runsFrom('tests/lib/lab-fetch.component.test.ts')).toEqual({ workspace: 'apps/backend', file: '../../tests/lib/lab-fetch.component.test.ts' });
  });

  it('runs a workspace test from its own workspace, and anything else from the checkout', () => {
    expect(runsFrom('apps/local-agent/src/join/steps/service.test.ts')).toEqual({ workspace: 'apps/local-agent', file: 'src/join/steps/service.test.ts' });
    expect(runsFrom('packages/engine-core/src/run.test.ts')).toEqual({ workspace: 'packages/engine-core', file: 'src/run.test.ts' });
    expect(runsFrom('scripts/sum.test.ts')).toEqual({ workspace: '.', file: 'scripts/sum.test.ts' });
  });

  it('runs vitest files and the scripts\' bats files, and nothing else', () => {
    for (const path of ['tests/lib/x.test.ts', 'apps/backend/src/a.integration.test.ts', 'apps/backend/src/b.real-temporal.test.ts', 'apps/frontend/src/C.test.tsx', 'scripts/root-node/tests/root-ready.bats']) expect(runnable(path), path).toBe(true);
    for (const path of ['tests/lib/x.ts', 'scripts/root-node/root-ready.sh', 'scripts/testing/unit.bash', 'tests/coupling/fixture-shell/scripts/tests/decide.bats']) expect(runnable(path), path).toBe(false);
  });

  it('runs a script\'s bats tests through the unit layer\'s runner of them, from the backend', () => {
    expect(runsFrom('scripts/root-node/tests/root-ready.bats')).toEqual({ workspace: 'apps/backend', file: '../../tests/lib/scripts-bats.test.ts' });
  });
});
