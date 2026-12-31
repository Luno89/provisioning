import { dirname, join, normalize } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Change } from './impact.js';
import { testCodeOf } from './test-code.js';

const none: Change = { whole: [], lines: {}, removedAfter: {} };
const lines = (file: string, ...changed: Array<[number, number]>): Change => ({ ...none, lines: { [file]: changed } });

function reaching(texts: Record<string, string>, roots: readonly string[], known: readonly string[] = []) {
  const resolve = (from: string, specifier: string): string | undefined => {
    const at = specifier.startsWith('.') ? normalize(join(dirname(from), specifier)).replace(/\.js$/, '.ts') : specifier;
    return at in texts ? at : undefined;
  };
  return testCodeOf({ files: Object.keys(texts), named: [], roots, known, read: (file) => texts[file]!, resolve }).reaching;
}

const HELPERS = {
  'tests/lib/room.ts': "import { join } from 'node:path';\nexport const roomOf = (at: string): string => join(at, 'room');\nexport function wait(): void {\n  roomOf('here');\n}\nexport const alone = 3;\nexport interface Room { at: string }\nstartUp();\nfunction startUp(): void {}\n",
  'tests/lib/vm.ts': "import { wait } from './room.js';\nexport const boot = (): void => wait();\nexport const image = 'fedora';\n",
  'tests/lib/vm.test.ts': "import { boot } from './vm.js';\nit('boots', () => boot());\n",
  'tests/lib/image.test.ts': "import { image } from './vm.js';\nit('names it', () => expect(image).toBe('fedora'));\n",
  'tests/lib/alone.test.ts': "import { alone } from './room.js';\nit('counts', () => expect(alone).toBe(3));\n",
  'tests/lib/other.test.ts': "it('is its own', () => expect(1).toBe(1));\n",
};
const TESTS = Object.keys(HELPERS).filter((file) => file.endsWith('.test.ts'));

describe('which test files run through a changed piece of test code', () => {
  it('reaches its importers through two hops, and nothing that imports the helper between for something else', () => {
    expect(reaching(HELPERS, TESTS)(['tests/lib/room.ts'], lines('tests/lib/room.ts', [2, 2]))).toEqual(['tests/lib/vm.test.ts']);
    expect(reaching(HELPERS, TESTS)(['tests/lib/room.ts'], lines('tests/lib/room.ts', [6, 6]))).toEqual(['tests/lib/alone.test.ts']);
  });

  it('reaches every importer when no line is named, and when what runs as the file loads changed', () => {
    const importers = ['tests/lib/alone.test.ts', 'tests/lib/image.test.ts', 'tests/lib/vm.test.ts'];
    expect(reaching(HELPERS, TESTS)(['tests/lib/room.ts'])).toEqual(importers);
    expect(reaching(HELPERS, TESTS)(['tests/lib/room.ts'], lines('tests/lib/room.ts', [8, 8]))).toEqual(importers);
    expect(reaching(HELPERS, TESTS)(['tests/lib/room.ts'], lines('tests/lib/room.ts', [9, 9]))).toEqual(importers);
  });

  it('reaches every importer when lines were removed between two pieces, since what they held is not known', () => {
    expect(reaching(HELPERS, TESTS)(['tests/lib/room.ts'], { ...none, removedAfter: { 'tests/lib/room.ts': [5] } })).toEqual(['tests/lib/alone.test.ts', 'tests/lib/image.test.ts', 'tests/lib/vm.test.ts']);
    expect(reaching(HELPERS, TESTS)(['tests/lib/room.ts'], { ...none, removedAfter: { 'tests/lib/room.ts': [4] } })).toEqual(['tests/lib/vm.test.ts']);
  });

  it('reaches nobody through a type, which no test runs', () => {
    expect(reaching(HELPERS, TESTS)(['tests/lib/room.ts'], lines('tests/lib/room.ts', [7, 7]))).toEqual([]);
  });

  it('reaches what uses a changed import, and only that', () => {
    expect(reaching(HELPERS, TESTS)(['tests/lib/room.ts'], lines('tests/lib/room.ts', [1, 1]))).toEqual(['tests/lib/vm.test.ts']);
  });

  it('is not misled by a name another scope declares for itself', () => {
    const texts = {
      'tests/lib/a.ts': 'export const run = (): number => 1;\n',
      'tests/lib/b.ts': "import { run } from './a.js';\nexport const own = (run: number): number => run;\nexport const block = (): number => { const run = 2; return run; };\nexport const uses = (): number => run();\n",
      'tests/lib/own.test.ts': "import { own, block } from './b.js';\nown(1); block();\n",
      'tests/lib/uses.test.ts': "import * as b from './b.js';\nb.uses();\n",
    };
    expect(reaching(texts, ['tests/lib/own.test.ts', 'tests/lib/uses.test.ts'])(['tests/lib/a.ts'], lines('tests/lib/a.ts', [1, 1]))).toEqual(['tests/lib/uses.test.ts']);
  });

  it('follows what is exported again, by name, under another name, whole, and as the default', () => {
    const texts = {
      'tests/lib/a.ts': 'export const one = 1;\nexport const two = 2;\nconst three = 3;\nexport default three;\n',
      'tests/lib/named.ts': "export { one as first } from './a.js';\n",
      'tests/lib/whole.ts': "export * from './a.js';\n",
      'tests/lib/first.test.ts': "import { first } from './named.js';\nexpect(first);\n",
      'tests/lib/two.test.ts': "import { two } from './whole.js';\nexpect(two);\n",
      'tests/lib/three.test.ts': "import three from './a.js';\nexpect(three);\n",
    };
    const reach = reaching(texts, ['tests/lib/first.test.ts', 'tests/lib/two.test.ts', 'tests/lib/three.test.ts']);
    expect(reach(['tests/lib/a.ts'], lines('tests/lib/a.ts', [1, 1]))).toEqual(['tests/lib/first.test.ts']);
    expect(reach(['tests/lib/a.ts'], lines('tests/lib/a.ts', [2, 2]))).toEqual(['tests/lib/two.test.ts']);
    expect(reach(['tests/lib/a.ts'], lines('tests/lib/a.ts', [3, 3]))).toEqual(['tests/lib/three.test.ts']);
  });

  it('follows a file loaded as the test runs, and a program or a fixture folder a test names to start it', () => {
    const texts = {
      'tests/lib/a.ts': 'export const one = 1;\n',
      'tests/tiers/program.ts': "import { one } from '../lib/a.js';\nconsole.log(one);\n",
      'tests/tiers/fixture-lock/holds.ts': "import { one } from '../../lib/a.js';\nconsole.log(one);\n",
      'tests/tiers/loads.test.ts': "it('loads', async () => { await import('../lib/a.js'); });\n",
      'tests/tiers/starts.test.ts': "it('starts', () => spawnSync(TSX, [join(import.meta.dirname, 'program.ts')]));\n",
      'tests/tiers/holds.test.ts': "it('holds', () => spawnSync(TSX, [join(import.meta.dirname, 'fixture-lock', name)]));\n",
      'tests/tiers/other.test.ts': "it('names no file', () => expect('one'));\n",
    };
    expect(reaching(texts, Object.keys(texts).filter((file) => file.endsWith('.test.ts')))(['tests/lib/a.ts'], lines('tests/lib/a.ts', [1, 1]))).toEqual(['tests/tiers/holds.test.ts', 'tests/tiers/loads.test.ts', 'tests/tiers/starts.test.ts']);
  });

  it('takes a file a config hands to vitest as reached through that config, which was read whole, never through the code that builds it', () => {
    const texts = {
      'tests/tiers/guard.ts': 'guard();\n',
      'tests/tiers/projects.ts': "const GUARD = here('./guard.ts');\nexport const tiers = () => [GUARD];\n",
      'apps/a/vitest.config.ts': "import { tiers } from '../../tests/tiers/projects.js';\nexport default tiers();\n",
    };
    const roots = ['tests/tiers/guard.ts', 'apps/a/vitest.config.ts'];
    expect(reaching(texts, roots, ['tests/tiers/guard.ts'])(['tests/tiers/guard.ts'])).toEqual(['tests/tiers/guard.ts']);
    expect(reaching(texts, roots, ['tests/tiers/guard.ts'])(['tests/tiers/projects.ts'], lines('tests/tiers/projects.ts', [2, 2]))).toEqual(['apps/a/vitest.config.ts']);
  });

  it('follows a product file a test names by its path from the root, whole or joined, whatever line of it changed', () => {
    const texts = {
      'apps/a/src/shape.ts': 'export interface Shape { at: string }\nexport const shape = 1;\n',
      'tests/lib/whole.test.ts': "read('apps/a/src/shape.ts');\n",
      'tests/lib/joined.test.ts': "read(join(ROOT, 'apps', 'a', 'src', 'shape.ts'));\n",
      'tests/lib/other.test.ts': "read('shape.ts');\n",
    };
    const tests = ['tests/lib/joined.test.ts', 'tests/lib/other.test.ts', 'tests/lib/whole.test.ts'];
    const { reaching: reach } = testCodeOf({ files: tests, named: Object.keys(texts), roots: tests, known: [], read: (file) => texts[file as keyof typeof texts], resolve: () => undefined });
    expect(reach(['apps/a/src/shape.ts'], lines('apps/a/src/shape.ts', [1, 1]))).toEqual(['tests/lib/joined.test.ts', 'tests/lib/whole.test.ts']);
  });

  it('says which lines use a changed piece, through what hands it on', () => {
    const texts: Record<string, string> = {
      'apps/a/src/limits.ts': 'export const most = 1;\nexport const least = 2;\n',
      'apps/a/src/index.ts': "export { most, least } from './limits.js';\n",
      'apps/a/src/service.ts': "import { most, least } from './index.js';\nexport const top = () => most;\nexport const low = () => least;\n",
      'tests/lib/service.test.ts': "import { top } from '../../apps/a/src/service.js';\ntop();\n",
    };
    const resolve = (from: string, specifier: string): string => normalize(join(dirname(from), specifier)).replace(/\.js$/, '.ts');
    const { using } = testCodeOf({ files: [], named: [], roots: ['tests/lib/service.test.ts'], known: [], read: (file) => texts[file]!, resolve });
    expect(using(['apps/a/src/limits.ts'], lines('apps/a/src/limits.ts', [2, 2]))).toEqual({ ...none, lines: { 'apps/a/src/limits.ts': [[2, 2]], 'apps/a/src/service.ts': [[3, 3]] } });
  });

  it('counts a test file that loads files by a path it works out as reached by any of them', () => {
    const texts = { 'tests/lib/a.ts': 'export const one = 1;\n', 'tests/tiers/every.test.ts': "it('loads every one', async () => { for (const file of found) await import(file); });\n" };
    expect(reaching(texts, ['tests/tiers/every.test.ts'])(['tests/lib/a.ts'], lines('tests/lib/a.ts', [1, 1]))).toEqual(['tests/tiers/every.test.ts']);
  });
});
