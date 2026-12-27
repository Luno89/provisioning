export type Kind = 'source' | 'test' | 'other';

export interface GateState { head: string; red?: { tests: string[]; unseen?: string[]; at: string }; refactor?: { files: string[]; at: string } }
export interface TestRun { passed: boolean; output: string }
export type Verdict = { allow: true; red?: { tests: string[]; unseen?: string[] } } | { allow: false; why: string };

const CODE = /\.(ts|tsx|js|mjs|cjs|sh)$/;
const SCRIPT_UNITS = /^scripts\/(.+\/)?tests\/[^/]+\.bats$/;
const RUNNABLE = /\.(test|integration\.test|real-[a-z-]+\.test)\.(ts|tsx)$/;
const TEST_FILE = /\.(test|integration\.test|real-[a-z-]+\.test)\.(ts|tsx)$|^tests\/[^/]+-live\.ts$/;
const SCRIPT_UNITS_RUNNER = 'tests/lib/scripts-bats.test.ts';

const CLUSTER_LAYER = /\.(dependency|container|integration|real-[^/.]+)\.test\.(ts|tsx|mjs)$/;

export const runnable = (path: string): boolean => RUNNABLE.test(path) || SCRIPT_UNITS.test(path);
export const startsClusters = (path: string): boolean => CLUSTER_LAYER.test(path);
const TEST_HELPER = /(^|\/)(testing|test|fixture[^/]*)\//;
const SOURCE_ROOTS = /^(apps\/[^/]+\/src|packages\/[^/]+|scripts|tests)\//;
const NOT_HELD = new Set(['tests/alignment/decisions.ts', 'tests/alignment/answers.ts', 'tests/alignment/v1-flows.ts']);

export function kindOf(path: string): Kind {
  if (TEST_FILE.test(path) || SCRIPT_UNITS.test(path) || (CODE.test(path) && TEST_HELPER.test(path))) return 'test';
  if (NOT_HELD.has(path)) return 'other';
  if (/^charts\/.*\.(ya?ml|tpl)$/.test(path)) return 'source';
  if (CODE.test(path) && SOURCE_ROOTS.test(path)) return 'source';
  return 'other';
}

export function vitestOf(checkout: string, gate: string, exists: (path: string) => boolean): string {
  const own = `${checkout}/node_modules/.bin/vitest`;
  return exists(own) ? own : `${gate}/node_modules/.bin/vitest`;
}

export function runsFrom(path: string): { workspace: string; file: string } {
  if (SCRIPT_UNITS.test(path)) return runsFrom(SCRIPT_UNITS_RUNNER);
  if (path.startsWith('tests/')) return { workspace: 'apps/backend', file: `../../${path}` };
  const workspace = /^(apps|packages)\/[^/]+\//.exec(path)?.[0].slice(0, -1);
  return workspace ? { workspace, file: path.slice(workspace.length + 1) } : { workspace: '.', file: path };
}

export function siblingTests(path: string, exists: (path: string) => boolean): string[] {
  const match = /^(.*)\.(ts|tsx)$/.exec(path);
  if (!match) return [];
  const stem = match[1]!;
  return ['', '.component', '.contract', '.container', '.integration'].flatMap((layer) => [`${stem}${layer}.test.ts`, `${stem}${layer}.test.tsx`]).filter(exists);
}

const RELATIVE_IMPORT = /(?:\bfrom\s+|\bimport\s*\(\s*|^\s*import\s+)['"](\.{1,2}\/[^'"]+)['"]/gm;

const joined = (from: string, specifier: string): string => {
  const parts = from.split('/').slice(0, -1);
  for (const part of specifier.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.') parts.push(part);
  }
  return parts.join('/');
};

export function importsOf(from: string, text: string): string[][] {
  return [...text.matchAll(RELATIVE_IMPORT)].map((match) => {
    const path = joined(from, match[1]!);
    if (/\.jsx?$/.test(path)) {
      const stem = path.replace(/\.jsx?$/, '');
      return [`${stem}.ts`, `${stem}.tsx`];
    }
    if (/\.(ts|tsx|mjs|cjs)$/.test(path)) return [path];
    return [`${path}.ts`, `${path}.tsx`, `${path}/index.ts`, `${path}/index.tsx`];
  });
}

const RE_EXPORT = /export\s+(type\s+)?(\*(\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\s+['"][^'"]+['"]\s*;?/g;

export function reExportsOnly(text: string): boolean {
  const found = text.match(RE_EXPORT) ?? [];
  return found.length > 0 && text.replace(RE_EXPORT, '').trim() === '';
}

export function importersOf(path: string, imports: ReadonlyMap<string, readonly (readonly string[])[]>): string[] {
  return [...imports].filter(([file, specifiers]) => file !== path && kindOf(file) === 'source' && specifiers.some((candidates) => candidates.includes(path))).map(([file]) => file);
}

export function runnersOf(changed: readonly string[], imports: ReadonlyMap<string, readonly (readonly string[])[]>): string[] {
  const importers = new Map<string, string[]>();
  for (const [file, specifiers] of imports) {
    for (const target of specifiers.flat()) importers.set(target, [...(importers.get(target) ?? []), file]);
  }
  const found: string[] = [];
  for (const path of changed) {
    if (runnable(path)) {
      found.push(path);
      continue;
    }
    const seen = new Set([path]);
    const waiting = [path];
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
      for (const importer of importers.get(next) ?? []) {
        if (seen.has(importer)) continue;
        seen.add(importer);
        if (runnable(importer)) found.push(importer);
        else waiting.push(importer);
      }
    }
  }
  return [...new Set(found)];
}

const WRITE_FIRST ='write the failing test first: this change has no new or changed test since the last commit, so there is nothing that shows the change is missing (red, then green, then refactor)';
const FAIL_FIRST = (tests: string[]) => `make it fail first: the new or changed tests (${tests.join(', ')}) already pass, so they cannot show the change is missing`;

export function editVerdict(state: GateState | undefined, head: string, changedTests: string[], run: TestRun | undefined, unseen: string[] = []): Verdict {
  if (state?.head === head && state.red) return { allow: true };
  if (changedTests.length === 0) return { allow: false, why: WRITE_FIRST };
  if (run && !run.passed) return { allow: true, red: { tests: changedTests } };
  if (unseen.length > 0) return { allow: true, red: { tests: changedTests, unseen } };
  if (!run) return { allow: false, why: 'the new or changed tests could not be run, so red is not shown' };
  return { allow: false, why: FAIL_FIRST(changedTests) };
}

export interface CommitFacts {
  state: GateState | undefined;
  head: string;
  source: string[];
  removalsOnly: boolean;
  shrinks?: boolean;
  newTests?: string[];
  changedTests: string[];
  siblings: string[];
  run: TestRun | undefined;
}

const FAILED = /(^|\s)(FAIL|×|AssertionError|Error:)\s/;

const tail = (output: string) => {
  const kept = output.split('\n').filter((line) => line.trim());
  const failed = kept.filter((line) => FAILED.test(line)).slice(0, 40);
  return [...failed, ...(failed.length > 0 ? ['…'] : []), ...kept.slice(-25)].join('\n');
};

export function commitVerdict(facts: CommitFacts): Verdict {
  if (facts.source.length === 0 || facts.removalsOnly) return { allow: true };
  const red = facts.state?.head === facts.head && facts.state.red;
  if (facts.shrinks && (facts.newTests ?? []).length === 0 && facts.changedTests.length > 0) {
    if (!facts.run?.passed) return { allow: false, why: `a removal keeps what is left of its tests green, and these do not pass:\n${tail(facts.run?.output ?? '')}` };
    return { allow: true };
  }
  if (facts.changedTests.length > 0) {
    if (!red) return { allow: false, why: `the new or changed tests (${facts.changedTests.join(', ')}) were never seen failing before the source changed: show red first, then make it pass` };
    if (!facts.run?.passed) return { allow: false, why: `the change's tests do not pass yet:\n${tail(facts.run?.output ?? '')}` };
    return { allow: true };
  }
  if (facts.siblings.length === 0) return { allow: false, why: `this changes ${facts.source.join(', ')} with no test written for it and no test next to it: write the failing test first` };
  if (!facts.run?.passed) return { allow: false, why: `a refactor keeps its tests green, and these do not pass:\n${tail(facts.run?.output ?? '')}` };
  return { allow: true };
}
