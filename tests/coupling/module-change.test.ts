import { describe, expect, it } from 'vitest';
import { changedOutsideFunctions as changedIn, type OutsideFunctions } from './module-change.js';

const changedOutsideFunctions = (before: string, after: string): OutsideFunctions => changedIn('src/lib.ts', before, after);

const BEFORE = [
  "import { a } from './a.js';",
  "import type { T } from './t.js';",
  "export { first } from './first.js';",
  'const LIMIT = 3;',
  'export const run = (): number => a() + LIMIT;',
  'export function other(): number { return 1; }',
  '',
].join('\n');
const now = (from: string, to: string): string => BEFORE.replace(from, to);
const nothing = { uses: [], loads: false };

describe('what a change outside every function can make run differently', () => {
  it('is nothing for a blank line, a comment, a type or a type import', () => {
    expect(changedOutsideFunctions(BEFORE, `\n// said\n${BEFORE}export interface Shape { a: string }\nexport type Name = string;\n`)).toEqual(nothing);
    expect(changedOutsideFunctions(BEFORE, now("import type { T } from './t.js';", "import type { T, U } from './t.js';"))).toEqual(nothing);
  });

  it('is nothing for a function that was added, or whose body changed, since the function itself is the change', () => {
    expect(changedOutsideFunctions(BEFORE, `${BEFORE}export const added = (): number => 2;\nfunction more(): void {}\n`)).toEqual(nothing);
    expect(changedOutsideFunctions(BEFORE, now('a() + LIMIT', 'a() - LIMIT').replace('return 1', 'return 2'))).toEqual(nothing);
  });

  it('is the lines that use an import that now comes from elsewhere, not the lines that use the others', () => {
    expect(changedOutsideFunctions(BEFORE, now("'./a.js'", "'./b.js'"))).toEqual({ uses: [5], loads: false });
    expect(changedOutsideFunctions(BEFORE, now('{ a }', '{ a, b }'))).toEqual(nothing);
  });

  it('is whatever loads the file for a value it makes on load, and for a module it now loads for its effects', () => {
    expect(changedOutsideFunctions(BEFORE, now('LIMIT = 3', 'LIMIT = 4'))).toEqual({ uses: [], loads: true });
    expect(changedOutsideFunctions(BEFORE, `import './effects.js';\n${BEFORE}`)).toEqual({ uses: [], loads: true });
  });

  it('is nothing for one more name handed on from a module already handed on, and whatever loads the file for a new module or a name gone', () => {
    expect(changedOutsideFunctions(BEFORE, now('{ first }', '{ first, second }'))).toEqual(nothing);
    expect(changedOutsideFunctions(BEFORE, `${BEFORE}export { third } from './third.js';\n`)).toEqual({ uses: [], loads: true });
    expect(changedOutsideFunctions(BEFORE, now("export { first } from './first.js';", ''))).toEqual({ uses: [], loads: true });
  });
});
