import { dirname, join, normalize } from 'node:path';
import { describe, expect, it } from 'vitest';
import { site, unit } from './code-fixture.js';
import type { Graph } from './graph.js';
import { onlyScriptsChanged, rerunWithReaders, type Change, type Rerun, type ShellReaders } from './impact.js';
import { testCodeOf } from './test-code.js';

const LIB = 'apps/backend/src/lib.ts';
const ROUTE = 'apps/backend/src/route.ts';
const ASKS = 'apps/frontend/src/asks.ts';
const INDEX = 'packages/provision/src/index.ts';
const PLACE = 'packages/provision/src/place.ts';
const HELD = 'apps/backend/src/lib.test.ts';
const PROVISION = 'packages/provision/src/place.test.ts';
const PAGE = 'apps/frontend/src/Page.integration.test.tsx';
const IMPORTS = 'tests/lib/imports-lib.test.ts';
const HELPED = 'tests/lib/helped.component.test.ts';
const READS = 'tests/lib/reads.test.ts';
const JOINS = 'tests/lib/joins.test.ts';
const BARREL = 'tests/lib/barrel.test.ts';
const ALONE = 'tests/lib/alone.test.ts';

const TEXTS: Record<string, string> = {
  [LIB]: 'export const used = () => 1;\nexport const spare = () => 2;\n',
  [ROUTE]: "import { used } from './lib.js';\nexport const route = () => used();\n",
  [ASKS]: "export const asks = () => fetch('/api');\nexport const quiet = () => 0;\n",
  [PLACE]: 'export const place = () => 1;\nexport const other = () => 2;\n',
  [INDEX]: "export { place } from './place.js';\nexport { other } from './place.js';\n",
  'tests/lib/helper.ts': "import { used } from '../../apps/backend/src/lib.js';\nexport const helped = () => used();\n",
  [HELD]: "import { used } from './lib.js';\nused();\n",
  [PROVISION]: "import { place } from './place.js';\nplace();\n",
  [PAGE]: "import { asks } from './asks.js';\nasks();\n",
  [IMPORTS]: "import { spare } from '../../apps/backend/src/lib.js';\nspare();\n",
  [HELPED]: "import { helped } from './helper.js';\nhelped();\n",
  [READS]: `read('${ROUTE}');\n`,
  [JOINS]: "read(join(ROOT, 'apps', 'backend', 'src', 'route.ts'));\n",
  [BARREL]: "import { place } from '../../packages/provision/src/index.js';\nplace();\n",
  [ALONE]: "it('is alone', () => {});\n",
  'package.json': JSON.stringify({ name: 'root', scripts: { build: 'tsc', dev: 'run' } }),
  'apps/backend/package.json': JSON.stringify({ name: 'backend', dependencies: { '@koala/provision': '*' } }),
  'apps/frontend/package.json': JSON.stringify({ name: 'frontend' }),
  'packages/provision/package.json': JSON.stringify({ name: '@koala/provision' }),
};
const tests = Object.keys(TEXTS).filter((file) => /\.test\.tsx?$/.test(file)).sort();
const read = (file: string): string => TEXTS[file] ?? '{}';
const resolve = (from: string, specifier: string): string | undefined => {
  const at = normalize(join(dirname(from), specifier)).replace(/\.js$/, '.ts');
  return at in TEXTS ? at : undefined;
};
const code = testCodeOf({ files: Object.keys(TEXTS).filter((file) => file.startsWith('tests/')), named: Object.keys(TEXTS), roots: tests, known: [], read, resolve });
const shell: ShellReaders = {
  referencing: (literal) => Object.keys(TEXTS).filter((file) => TEXTS[file]!.includes(literal)),
  read, importers: code.reaching, naming: code.naming, using: code.using, configured: () => [],
};
const spans = (id: string, file: string, line: number, inTest = false) => unit(id, file, id, { line, ends: { line, column: 40 }, inTest });
const calls = (from: string, file: string, to: string) => ({ from, site: site(file, 2), to: [to], through: 'call' as const });
const graph: Graph = {
  units: { used: spans('used', LIB, 1), spare: spans('spare', LIB, 2), route: spans('route', ROUTE, 2), asks: spans('asks', ASKS, 1), quiet: spans('quiet', ASKS, 2), place: spans('place', PLACE, 1), other: spans('other', PLACE, 2), held: spans('held', HELD, 2, true), provision: spans('provision', PROVISION, 2, true) },
  edges: [calls('route', ROUTE, 'used'), { ...calls('asks', ASKS, 'route'), through: 'http' }, calls('held', HELD, 'used'), calls('provision', PROVISION, 'place')],
  unresolved: [], unmatched: [], records: [],
};
const none: Change = { whole: [], lines: {}, removedAfter: {} };
const line = (file: string, at: number): Change => ({ ...none, lines: { [file]: [[at, at]] } });
const plan = (change: Change, over: Partial<ShellReaders> = {}): Rerun => rerunWithReaders(graph, change, tests, { ...shell, ...over });
const narrow = (files: readonly string[]) => expect.objectContaining({ full: false, tests: [...files].sort(), unheld: [] });

describe('a test file the code graph does not hold', () => {
  it('runs for a changed product function only when it imports it, itself, through a helper, or through the functions and requests between', () => {
    expect(plan(line(LIB, 1))).toEqual(narrow([HELD, HELPED, PAGE, READS, JOINS]));
    expect(plan(line(LIB, 2))).toEqual(narrow([IMPORTS]));
    expect(plan(line(ASKS, 2))).toEqual(narrow([]));
  });

  it('runs for a product file it names by its path, written whole or joined', () => {
    expect(plan(line(ROUTE, 2))).toEqual(narrow([PAGE, READS, JOINS]));
  });

  it('runs for its own change, and for a document never', () => {
    expect(plan({ ...none, whole: [ALONE] })).toEqual(narrow([ALONE]));
    expect(plan({ ...none, whole: ['docs/plans/next.md', 'CLAUDE.md'] })).toEqual(narrow([]));
  });
});

describe('a test that names a product file by its path', () => {
  const ENTRY = 'apps/backend/src/entry.ts';
  const DEEP = 'apps/backend/src/deep.ts';
  const texts: Record<string, string> = {
    [ENTRY]: "import { deep } from './deep.js';\nexport const start = () => deep();\n",
    [DEEP]: 'export const deep = () => 1;\nexport const apart = () => 2;\n',
    'apps/backend/testing/started.ts': "export const entry = join(import.meta.dirname, '../src/entry.ts');\nexport const other = 1;\n",
    'apps/backend/src/beside.test.ts': "read(new URL('./entry.ts', import.meta.url));\n",
    'apps/backend/src/area/up.test.ts': "read(join(here, '..', 'entry.ts'));\n",
    'apps/backend/src/area/listed.test.ts': "for (const file of ['entry.ts']) read(join(here, '..', file));\n",
    'apps/backend/src/area/started.integration.test.ts': "run(['--import', TSX, join(BACKEND, 'src/entry.ts')]);\n",
    'apps/backend/src/helped.integration.test.ts': "import { entry } from '../testing/started.js';\nrun(entry);\n",
    'apps/frontend/src/across.test.ts': "read('../../backend/src/entry.ts');\n",
    'tests/lib/from-root.test.ts': "read('apps/backend/src/entry.ts');\n",
    'apps/backend/src/mocks.test.ts': "vi.mock('./entry.js');\n",
    'apps/backend/src/other-half.test.ts': "import { other } from '../testing/started.js';\nexpect(other);\n",
    'apps/frontend/src/entry-name.test.ts': "expect(name).toBe('entry.ts');\n",
  };
  const all = Object.keys(texts).filter((file) => file.includes('.test.')).sort();
  const naming = all.filter((file) => !/mocks|other-half|entry-name/.test(file));
  const world = testCodeOf({
    files: Object.keys(texts).filter((file) => file.includes('/testing/')), named: [ENTRY, DEEP], roots: all, known: [], read: (file) => texts[file]!,
    resolve: (from, specifier) => { const at = normalize(join(dirname(from), specifier)).replace(/\.js$/, '.ts'); return at in texts ? at : undefined; },
  });
  const readers: ShellReaders = { referencing: () => [], read: (file) => texts[file]!, importers: world.reaching, naming: world.naming, using: world.using, configured: () => [] };
  const product = { start: spans('start', ENTRY, 2), deep: spans('deep', DEEP, 1), apart: spans('apart', DEEP, 2) };
  const inWorkspaces = Object.fromEntries(all.filter((file) => file.startsWith('apps/')).map((file) => [file, spans(file, file, 1, true)]));
  const holding: Graph = { units: { ...product, ...inWorkspaces }, edges: [calls('start', ENTRY, 'deep')], unresolved: [], unmatched: [], records: [] };
  const reached = (change: Change) => rerunWithReaders(holding, change, all, readers);

  it('runs for that file\'s changes wherever the test lives and whichever folder above it the path is written from, itself or through a helper', () => {
    expect(reached(line(ENTRY, 2))).toEqual(narrow(naming));
    expect(reached({ ...none, whole: [ENTRY] })).toEqual(narrow(naming));
  });

  it('runs for what the named file runs through, and not for what it does not', () => {
    expect(reached(line(DEEP, 1))).toEqual(narrow(naming));
    expect(reached(line(DEEP, 2))).toEqual(narrow([]));
  });
});

describe('a product file that only hands on what others export', () => {
  it('reaches what imports the changed name through it, never what shares its name', () => {
    const referencing = (literal: string): string[] => (literal === 'index.ts' ? ['package-lock.json', ...tests] : []);
    expect(plan(line(INDEX, 1), { referencing })).toEqual(narrow([BARREL]));
    expect(plan(line(INDEX, 2), { referencing })).toEqual(narrow([]));
  });

  it('reaches, for constants alone, what runs the product functions that use them, over a request too', () => {
    const limits = 'apps/backend/src/limits.ts';
    const using = (files: readonly string[]): Change => (files.includes(limits) ? line(ROUTE, 2) : none);
    expect(plan(line(limits, 1), { using, referencing: () => tests })).toEqual(narrow([PAGE, READS, JOINS]));
  });
});

describe('a changed package.json or tsconfig', () => {
  const ROOT_MANIFEST = 'package.json';
  it('reaches, when only scripts changed, the test files that run those scripts, or none', () => {
    const referencing = (literal: string): string[] => (literal === 'npm run build' ? [ALONE] : []);
    expect(plan({ ...line(ROOT_MANIFEST, 1), scripts: { [ROOT_MANIFEST]: ['build'] } }, { referencing })).toEqual(narrow([ALONE]));
    expect(plan({ ...line(ROOT_MANIFEST, 1), scripts: { [ROOT_MANIFEST]: ['dev'] } }, { referencing })).toEqual(narrow([]));
  });

  it('does not reach what names a script only in a message, in a shell file of any folder, and reaches what runs it there', () => {
    const hook = '.claude/hooks/guard.sh';
    const over = (text: string): Partial<ShellReaders> => ({
      read: (file) => (file === hook ? text : read(file)),
      referencing: (literal) => (literal === 'npm run build' ? [hook] : literal === 'guard.sh' ? [ALONE] : []),
    });
    const change = { ...line(ROOT_MANIFEST, 1), scripts: { [ROOT_MANIFEST]: ['build'] } };
    expect(plan(change, over('refuse "Only the owner does this, through npm run build."\n'))).toEqual(narrow([]));
    expect(plan(change, over('npm run build\n'))).toEqual(narrow([ALONE]));
  });

  it('reaches, for one workspace\'s own, that workspace\'s test files and those of the workspaces that depend on it', () => {
    expect(plan(line('apps/frontend/package.json', 1))).toEqual(narrow([PAGE]));
    expect(plan(line('apps/frontend/tsconfig.app.json', 1))).toEqual(narrow([PAGE]));
    expect(plan(line('packages/provision/package.json', 1))).toEqual(narrow(tests.filter((test) => test !== PAGE)));
  });

  it('is every file for what every workspace is installed or resolved by, saying why', () => {
    expect(plan(line(ROOT_MANIFEST, 1))).toEqual({ full: true, because: 'package.json, which decides the packages every workspace runs with, and no import says which' });
    expect(plan(line('package-lock.json', 1))).toEqual({ full: true, because: 'package-lock.json, which decides the version of every package every workspace runs with, and no import says which' });
    expect(plan(line('tests/tsconfig.json', 1))).toEqual({ full: true, because: 'tests/tsconfig.json, which decides how the code of every workspace is resolved, and no import says which' });
  });

  it('knows a change to nothing but scripts by its text before and after, naming the scripts added, changed and removed', () => {
    const text = (scripts: object, more: object = {}) => JSON.stringify({ name: 'a', scripts, ...more });
    expect(onlyScriptsChanged(text({ a: '1', b: '2', c: '3' }), text({ a: '1', b: 'two', d: '4' }))).toEqual(['b', 'c', 'd']);
    expect(onlyScriptsChanged(text({ a: '1' }), text({ a: '2' }, { dependencies: { x: '1' } }))).toBeUndefined();
  });
});

describe('a deleted file', () => {
  const gone = (...files: string[]): Change => ({ ...none, gone: files });
  it('reaches the test files that still import it or name it, and none when nothing does', () => {
    const texts: Record<string, string> = { [IMPORTS]: "import { old } from '../../apps/backend/src/old.js';\n", [ALONE]: "import { old } from './old.js';\n", [READS]: "read('apps/backend/src/old.ts');\n" };
    const over = { read: (file: string) => texts[file] ?? read(file), referencing: (literal: string) => Object.keys(texts).filter((file) => texts[file]!.includes(literal)) };
    expect(plan(gone('apps/backend/src/old.ts'), over)).toEqual(narrow([IMPORTS, READS]));
    expect(plan(gone('apps/backend/src/never.ts'), over)).toEqual(narrow([]));
  });

  it('reaches what reaches the product code that still imports it', () => {
    const over = { read: (file: string) => (file === ROUTE ? "import { old } from './old.js';\n" : read(file)), referencing: (literal: string) => (literal.includes('old') ? [ROUTE] : []) };
    expect(plan(gone('apps/backend/src/old.ts'), over)).toEqual(narrow([PAGE, READS, JOINS]));
  });

  it('is no reason to run anything when it was a document or a script nothing runs, and every file when it was a manifest or a vitest file', () => {
    expect(plan(gone('docs/old.md', 'scripts/old.sh'), { referencing: () => [] })).toEqual(narrow([]));
    expect(plan(gone('apps/old/package.json'))).toEqual({ full: true, because: 'apps/old/package.json, which is gone, and what ran under it cannot be known' });
    expect(plan(gone('apps/old/vitest.config.ts'))).toEqual({ full: true, because: 'apps/old/vitest.config.ts, which is gone, and what ran under it cannot be known' });
  });
});
