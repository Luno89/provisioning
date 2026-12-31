import { describe, expect, it } from 'vitest';
import { importedAmong, site, unit } from './code-fixture.js';
import type { Graph } from './graph.js';
import { filesToRerun, reachedSaid, rerunWithReaders, type Change, type Rerun, type ShellReaders, type Why } from './impact.js';
import { testCodeOf } from './test-code.js';
import { configuredBy, type Configured } from './test-configs.js';

const TEXTS: Record<string, string> = {
  'tests/tiers/projects.ts': "export const REPORTERS = [here('./says.ts')];\nexport const RUNNER = here('./cut-runner.ts');\nexport const tiers = () => [RUNNER];\n",
  'tests/tiers/cut-runner.ts': "import { cutKept } from '../lib/test-runs.js';\nexport default class { start() { cutKept(); } }\n",
  'tests/tiers/says.ts': 'export default class {}\n',
  'tests/tiers/page-says.ts': 'export default class {}\n',
  'tests/tiers/room.ts': "import { memory } from '../lib/memory.js';\nexport const room = () => memory();\nexport const refuse = () => room();\n",
  'tests/lib/memory.ts': 'export const memory = () => 1;\nexport const largest = () => 2;\n',
  'tests/lib/test-runs.ts': 'export const cutKept = () => false;\nexport const waiting = () => 1;\n',
  'tests/lib/disposable-vm.ts': "import { room } from '../tiers/room.js';\nexport const boot = () => room();\nexport const named = () => 'vm';\n",
  'tests/lib/nobody.ts': 'export const nobody = 1;\n',
  'tests/root-steps/root-base-setup.ts': "import { boot } from '../lib/disposable-vm.js';\nexport default () => boot();\n",
  'packages/environments/src/run.ts': 'export const runOf = () => 1;\nexport const aliveNow = () => 2;\n',
  'packages/environments/testing/world-setup.ts': "import { runOf } from '../src/run.js';\nexport default () => runOf();\n",
  'apps/backend/vitest.config.ts': "import { tiers } from '../../tests/tiers/projects.js';\nexport default tiers();\n",
  'apps/frontend/vitest.config.ts': "import { tiers } from '../../tests/tiers/projects.js';\nexport default tiers();\n",
  'tests/tiers/room.test.ts': "import { refuse } from './room.js';\nrefuse();\n",
  'tests/lib/disposable-vm.container.test.ts': "import { boot } from './disposable-vm.js';\nboot();\n",
  'tests/lib/waiting.test.ts': "import { waiting } from './test-runs.js';\nwaiting();\n",
  'tests/root-steps/k3s.container.test.ts': "it('installs k3s', () => {});\n",
  'packages/environments/src/run.test.ts': "import { aliveNow } from './run.js';\naliveNow();\n",
  'apps/frontend/src/Page.test.ts': "it('draws', () => {});\n",
  'apps/backend/src/Service.test.ts': "it('serves', () => {});\n",
};
const tests = Object.keys(TEXTS).filter((file) => file.endsWith('.test.ts')).sort();
const every = (workspace: string, project: string, names: string[]): Configured => ({ config: `${workspace}/vitest.config.ts`, workspace, project, names, loaded: names.filter((name) => name === RUNNER) });
const RUNNER = 'tests/tiers/cut-runner.ts';
const SAYS = 'tests/tiers/says.ts';
const WORLD = 'packages/environments/testing/world-setup.ts';
const ROOT_BASE = 'tests/root-steps/root-base-setup.ts';
const CONFIGURED: Configured[] = [
  every('apps/backend', 'unit', [SAYS, RUNNER]),
  every('apps/backend', 'container', [SAYS, RUNNER, WORLD, ROOT_BASE]),
  every('apps/frontend', 'unit', ['tests/tiers/page-says.ts', RUNNER]),
  { ...every('packages/environments', 'unit', [SAYS, RUNNER]), config: 'apps/backend/vitest.config.ts' },
];

const resolve = importedAmong(TEXTS);
const known = [...new Set(CONFIGURED.flatMap(({ names }) => names))];
const code = testCodeOf({ files: Object.keys(TEXTS), named: [], roots: [...new Set([...tests, ...known, ...CONFIGURED.map(({ config }) => config)])], known, read: (file) => TEXTS[file]!, resolve });
const named: Record<string, string[]> = {};
const shell: ShellReaders = { referencing: (literal) => named[literal] ?? [], read: (file) => TEXTS[file] ?? '', importers: code.reaching, naming: code.naming, using: code.using, configured: () => CONFIGURED };
const SERVICE = 'apps/backend/src/Service.ts';
const graph: Graph = {
  units: { service: unit('service', SERVICE, 'serve', { line: 1, ends: { line: 3, column: 1 } }), serves: unit('serves', 'apps/backend/src/Service.test.ts', '(anonymous)', { line: 1, ends: { line: 1, column: 9 }, inTest: true }) },
  edges: [{ from: 'serves', site: site('apps/backend/src/Service.test.ts', 1), to: ['service'], through: 'call' }],
  unresolved: [], unmatched: [], records: [],
};
const none: Change = { whole: [], lines: {}, removedAfter: {} };
const lines = (file: string, line: number): Change => ({ ...none, lines: { [file]: [[line, line]] } });
const plan = (change: Change, over: Partial<ShellReaders> = {}): Rerun => rerunWithReaders(graph, change, tests, { ...shell, ...over });
const placed = (change: Change): string[] => { const answer = plan(change); if (answer.full) throw new Error(answer.because); return answer.tests; };

describe('which test files a change to test machinery reaches', () => {
  it('reaches a helper\'s importers through two hops and nothing else, naming the change each was reached from', () => {
    expect(plan(lines('tests/lib/memory.ts', 1), { configured: () => [] })).toEqual({
      full: false, tests: ['tests/lib/disposable-vm.container.test.ts', 'tests/tiers/room.test.ts'], unheld: [],
      why: { 'tests/lib/disposable-vm.container.test.ts': [{ changed: 'tests/lib/memory.ts', by: 'import' }], 'tests/tiers/room.test.ts': [{ changed: 'tests/lib/memory.ts', by: 'import' }] },
    });
  });

  it('reaches, for a reporter one project\'s config names, that project\'s files only, naming the config', () => {
    expect(plan({ ...none, whole: ['tests/tiers/page-says.ts'] })).toEqual({
      full: false, tests: ['apps/frontend/src/Page.test.ts'], unheld: [],
      why: { 'apps/frontend/src/Page.test.ts': [{ changed: 'tests/tiers/page-says.ts', by: 'config', config: 'apps/frontend/vitest.config.ts', project: 'unit', names: ['tests/tiers/page-says.ts'] }] },
    });
  });

  it('reaches, for one workspace\'s own config, that workspace\'s files only', () => {
    expect(placed(lines('apps/frontend/vitest.config.ts', 2))).toEqual(['apps/frontend/src/Page.test.ts']);
  });

  it('is full for what every workspace\'s config is built from, and says which configs and why', () => {
    expect(plan(lines('tests/tiers/projects.ts', 3))).toEqual({ full: true, because: 'tests/tiers/projects.ts, which every project of every workspace runs its test files under, through apps/backend/vitest.config.ts, apps/frontend/vitest.config.ts' });
  });

  it('reaches nothing for a helper nothing imports, and says so', () => {
    expect(plan({ ...none, whole: ['tests/lib/nobody.ts'] })).toEqual({ full: false, tests: [], unheld: [], unreached: ['tests/lib/nobody.ts'] });
  });

  it('is not reached through a file the gather never reads, such as a comment in .gitignore', () => {
    const referencing = (literal: string): string[] => (literal === 'tests/lib/nobody.ts' ? ['.gitignore'] : literal === '.gitignore' ? tests : []);
    expect(plan({ ...none, whole: ['tests/lib/nobody.ts'] }, { referencing })).toEqual({ full: false, tests: [], unheld: [], unreached: ['tests/lib/nobody.ts'] });
  });

  it('names a few of the files every project is reached through, and counts the rest', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => `tests/tiers/${name}.ts`);
    const answer = plan({ ...none, whole: [RUNNER] }, { importers: () => names, configured: () => CONFIGURED.map((one) => ({ ...one, names })) });
    expect(answer).toMatchObject({ full: true, because: expect.stringMatching(/through tests\/tiers\/a\.ts, tests\/tiers\/b\.ts, tests\/tiers\/c\.ts, tests\/tiers\/d\.ts and 2 more$/) });
  });

  it('reaches a changed test file itself, beside what a changed helper reaches', () => {
    const [service, waiting, room] = ['apps/backend/src/Service.test.ts', 'tests/lib/waiting.test.ts', 'tests/tiers/room.test.ts'];
    expect(plan({ ...none, whole: [service, waiting], lines: { 'tests/tiers/room.ts': [[3, 3]] } })).toEqual({
      full: false, tests: [service, waiting, room], unheld: [],
      why: { [service]: [{ changed: service, by: 'itself' }], [waiting]: [{ changed: waiting, by: 'itself' }], [room]: [{ changed: 'tests/tiers/room.ts', by: 'import' }] },
    });
  });

  it('reaches, for a changed test file another test file takes something from, that one too', () => {
    const waiting = 'tests/lib/waiting.test.ts';
    const answer = plan({ ...none, whole: [waiting] }, { importers: () => [waiting, 'tests/tiers/room.test.ts'] });
    expect(answer).toMatchObject({ tests: [waiting, 'tests/tiers/room.test.ts'], why: { [waiting]: [{ by: 'itself' }], 'tests/tiers/room.test.ts': [{ changed: waiting, by: 'import' }] } });
  });

  it('is full for the root package.json or the tests\' tsconfig, whose reach no import says, and says why', () => {
    expect(plan({ ...none, whole: ['package.json'] })).toEqual({ full: true, because: 'package.json, which decides the packages every workspace runs with, and no import says which' });
    expect(plan({ ...none, whole: ['tests/tsconfig.json'] })).toEqual({ full: true, because: 'tests/tsconfig.json, which decides how the code of every workspace is resolved, and no import says which' });
  });

  it('reaches, for a file of a fixture folder that is no code, the tests that name the folder, its own package.json included', () => {
    const answer = plan({ ...none, whole: ['tests/tiers/fixture-run/package.json'] }, { referencing: (literal) => (literal === 'fixture-run' ? ['tests/lib/waiting.test.ts'] : literal === 'package.json' ? tests : []) });
    expect(answer).toEqual({ full: false, tests: ['tests/lib/waiting.test.ts'], unheld: [] });
  });

  it('is full for a script a vitest config runs that no gathered project is known by', () => {
    named['setup.sh'] = ['apps/backend/vitest.stryker.config.ts'];
    expect(plan({ ...none, whole: ['scripts/setup.sh'] }, { read: () => "spawnSync('bash', ['scripts/setup.sh']);\n" })).toEqual({ full: true, because: "scripts/setup.sh, which apps/backend/vitest.stryker.config.ts runs, a file the coupler's plan cannot follow" });
  });

  it('reaches, for a data file a configured setup reads, the files that run under that setup', () => {
    const file = 'tests/tiers/own-starts.json';
    const read = (at: string): string => (at === ROOT_BASE ? `readFileSync('${file}');\n` : TEXTS[at] ?? '');
    const answer = plan({ ...none, whole: [file] }, { read, referencing: (literal) => (literal === file ? [ROOT_BASE] : []) });
    expect(answer).toMatchObject({ full: false, tests: ['tests/lib/disposable-vm.container.test.ts', 'tests/root-steps/k3s.container.test.ts'] });
  });
});

describe('the files that made both runs of 2026-12-30 run every tier test file', () => {
  it('tests/tiers/cut-runner.ts is every project\'s runner, so it is still every test file', () => {
    expect(plan(lines('tests/tiers/cut-runner.ts', 2))).toEqual({ full: true, because: 'tests/tiers/cut-runner.ts, which every project of every workspace runs its test files under, through tests/tiers/cut-runner.ts' });
  });

  it('tests/tiers/room.ts reaches its importers and the project whose setup boots a VM through it', () => {
    expect(placed(lines('tests/tiers/room.ts', 2))).toEqual(['tests/lib/disposable-vm.container.test.ts', 'tests/root-steps/k3s.container.test.ts', 'tests/tiers/room.test.ts']);
    expect(placed(lines('tests/tiers/room.ts', 3))).toEqual(['tests/tiers/room.test.ts']);
  });

  it('tests/lib/disposable-vm.ts reaches its importers and that same project, and nothing for a function only the VMs\' owner calls', () => {
    expect(placed(lines('tests/lib/disposable-vm.ts', 2))).toEqual(['tests/lib/disposable-vm.container.test.ts', 'tests/root-steps/k3s.container.test.ts']);
    expect(placed(lines('tests/lib/disposable-vm.ts', 3))).toEqual([]);
  });

  it('packages/environments/src/run.ts reaches the projects whose world is started through the changed function, and only its importers for one no world uses', () => {
    expect(placed(lines('packages/environments/src/run.ts', 1))).toEqual(['tests/lib/disposable-vm.container.test.ts', 'tests/root-steps/k3s.container.test.ts']);
    expect(placed(lines('packages/environments/src/run.ts', 2))).toEqual(['packages/environments/src/run.test.ts']);
  });
});

describe('what a plan hands on', () => {
  it('keeps why each file was reached and what reached nothing in the files to run', () => {
    const answer = plan({ ...none, whole: ['tests/tiers/page-says.ts', 'tests/lib/nobody.ts'] });
    expect(filesToRerun(answer, tests.length, [])).toMatchObject({ full: false, files: ['apps/frontend/src/Page.test.ts'], why: { 'apps/frontend/src/Page.test.ts': [{ by: 'config' }] }, unreached: ['tests/lib/nobody.ts'] });
  });
});

describe('what is said of why test files run', () => {
  it('counts the files each changed file reaches, by import, by name and by which project\'s config, and names what reaches none', () => {
    const container = { changed: 'a.ts', by: 'config', config: 'apps/backend/vitest.config.ts', project: 'container', names: [ROOT_BASE] } as const;
    const why: Record<string, Why[]> = { one: [{ changed: 'a.ts', by: 'import' }, { ...container, names: [ROOT_BASE] }], two: [{ ...container, names: [ROOT_BASE] }], three: [{ changed: 'b.ts', by: 'name' }] };
    expect(reachedSaid({ why, unreached: ['c.ts'] })).toEqual([
      '  a.ts: test files that import it: 1',
      '  a.ts: test files run by the container project of apps/backend/vitest.config.ts, under tests/root-steps/root-base-setup.ts: 2',
      '  b.ts: test files that name it: 1',
      '  c.ts: no test file runs through it',
    ]);
    expect(reachedSaid({})).toEqual([]);
  });
});

describe('what a vitest config names', () => {
  it('takes every file each project runs under, the config\'s own and those it inherits, as the repository names them, and which of them each test file loads itself', () => {
    const config = {
      reporters: ['default', '/repo/tests/tiers/says.ts', ['./own-says.ts', { quiet: true }]], environment: 'jsdom', setupFiles: './all.ts',
      projects: [
        { test: { name: 'unit', runner: '/repo/tests/tiers/cut-runner.ts', globalSetup: ['./world.ts'], setupFiles: ['../backend/setup.ts'] } },
        { test: { name: 'component', environment: './page.ts' } },
      ],
    };
    expect(configuredBy('/repo', 'apps/frontend', config)).toEqual([
      { config: 'apps/frontend/vitest.config.ts', workspace: 'apps/frontend', project: 'unit', names: ['apps/backend/setup.ts', 'apps/frontend/all.ts', 'apps/frontend/own-says.ts', 'apps/frontend/world.ts', 'tests/tiers/cut-runner.ts', 'tests/tiers/says.ts'], loaded: ['apps/backend/setup.ts', 'apps/frontend/all.ts', 'tests/tiers/cut-runner.ts'] },
      { config: 'apps/frontend/vitest.config.ts', workspace: 'apps/frontend', project: 'component', names: ['apps/frontend/all.ts', 'apps/frontend/own-says.ts', 'apps/frontend/page.ts', 'tests/tiers/says.ts'], loaded: ['apps/frontend/all.ts', 'apps/frontend/page.ts'] },
    ]);
  });

  it('refuses a config with no named projects, whose files nothing could place', () => {
    expect(() => configuredBy('/repo', 'apps/frontend', { reporters: [] })).toThrow('apps/frontend/vitest.config.ts names no projects, so the plan cannot say which test files run under what it names');
  });
});
