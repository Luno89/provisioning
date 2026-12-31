import { describe, expect, it } from 'vitest';
import { unit } from './code-fixture.js';
import type { Graph } from './graph.js';
import type { KeptProof } from './proofs.js';
import { ranIt, wantedFor, type RanWorld } from './ran-it.js';

const LIB = 'apps/backend/src/a/lib.ts';
const CALLER = 'apps/backend/src/a/caller.ts';
const SCRIPT = 'scripts/setup.sh';
const at = (file: string, line: number, name: string) => unit(`${file}:${line}:1`, file, name, { line, ends: { line: line + 2, column: 1 } });
const all = [at(LIB, 1, 'first'), at(LIB, 12, 'second'), at(CALLER, 1, 'caller')];
const graph: Graph = {
  units: Object.fromEntries(all.map((one) => [one.id, one])),
  edges: [{ from: `${CALLER}:1:1`, site: { file: CALLER, line: 2, column: 1, start: 0, end: 0 }, to: [`${LIB}:12:1`], through: 'call' }],
  unresolved: [], unmatched: [], records: [],
};
const proof = (test: string, files: Record<string, string>, units: string[], more: Partial<KeptProof> = {}): KeptProof => ({ test, at: '2026-12-31T00:00:00.000Z', passed: true, layer: 'unit', files, ran: files, versions: {}, links: [], units, ...more });
const change = { whole: [], lines: { [LIB]: [[13, 13]] as const, [SCRIPT]: [[1, 1]] as const }, removedAfter: {} };
const world: RanWorld = {
  graph,
  now: { [LIB]: 'now', [CALLER]: 'same', [SCRIPT]: 'now' },
  inHistory: (_file, hash) => hash === 'was',
  linesNow: () => (line) => (line === 1 ? undefined : line + 2),
};
const read = (...proofs: KeptProof[]) => {
  const { functions, files, proven } = ranIt(proofs, wantedFor(graph, change), world);
  const plain = (found: ReadonlyMap<string, ReadonlySet<string>>) => Object.fromEntries([...found].map(([key, tests]) => [key, [...tests].sort()]));
  return { functions: plain(functions), files: plain(files), proven: [...proven].sort() };
};

describe('which test files the kept proofs show ran the changed code', () => {
  it('is those that ran a changed file\'s function at an earlier version, at the line it stands on now, and none for one whose own line changed', () => {
    const { functions } = read(proof('a.test.ts', { [LIB]: 'was' }, [`${LIB}:1:1`, `${LIB}:10:1`]));
    expect(functions).toEqual({ [`${LIB}:12:1`]: ['a.test.ts'] });
  });

  it('leaves out a version of the file this tree never held, for the function and for the file', () => {
    expect(read(proof('a.test.ts', { [LIB]: 'of another branch' }, [`${LIB}:10:1`]))).toEqual({ functions: {}, files: {}, proven: ['a.test.ts'] });
  });

  it('counts a run that failed, since it ran the code all the same, and not a run that ran nothing', () => {
    expect(read(proof('a.test.ts', { [LIB]: 'now' }, [`${LIB}:12:1`], { passed: false }), proof('b.test.ts', {}, []))).toEqual({
      functions: { [`${LIB}:12:1`]: ['a.test.ts'] }, files: { [LIB]: ['a.test.ts'] }, proven: ['a.test.ts'],
    });
  });

  it('says who loaded a changed file whose functions are not recorded, a shell script\'s bats file as the test file that runs it', () => {
    expect(read(proof('scripts/tests/setup.bats', { [SCRIPT]: 'was' }, [])).files).toEqual({ [SCRIPT]: ['tests/lib/scripts-bats.test.ts'] });
  });

  it('says who ran the callers of the changed functions, in files that did not change, only from runs of the code they hold now', () => {
    expect(read(proof('a.test.ts', { [CALLER]: 'same' }, [`${CALLER}:1:1`]), proof('b.test.ts', { [CALLER]: 'was' }, [`${CALLER}:1:1`])).functions).toEqual({ [`${CALLER}:1:1`]: ['a.test.ts'] });
  });
});
