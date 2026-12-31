import type { ShellReaders } from './impact.js';
import { testCodeOf, type TestCode } from './test-code.js';
import { configuredIn, type Configured } from './test-configs.js';
import { readIn, referencingIn, resolverIn } from '../lib/imports.js';

const TEST_CODE = /^(tests|scripts)\/|(^|\/)(testing|tests?|__tests__)\/|(^|\/)vitest\.[^/]*\.ts$|^packages\/environments\//;

function once<T>(make: () => T): () => T {
  let made: { value: T } | undefined;
  return () => (made ??= { value: make() }).value;
}

export function readersIn(root: string, files: readonly string[], tests: readonly string[]): ShellReaders {
  const read = readIn(root);
  const configured = once((): Configured[] => configuredIn(root));
  const code = once((): TestCode => {
    const known = [...new Set(configured().flatMap(({ names }) => names))];
    const configs = configured().map(({ config }) => config);
    return testCodeOf({ files: files.filter((file) => TEST_CODE.test(file)), named: files.filter((file) => !TEST_CODE.test(file)), roots: [...new Set([...tests, ...known, ...configs])], known, read, resolve: resolverIn(root) });
  });
  return { referencing: referencingIn(root), read, importers: (helpers, change) => code().reaching(helpers, change), naming: (named) => code().naming(named), using: (changed, change) => code().using(changed, change), configured };
}
