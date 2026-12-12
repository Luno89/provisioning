import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from './artifacts.js';
import { AREAS, evidenceFrom, evidenceOf, recordOf, scoresIn, survivorsIn, type MutationReport } from './mutation.js';
import type { Unit } from './graph.js';

const report: MutationReport = {
  files: {
    'src/a.ts': {
      mutants: [
        { id: '1', status: 'Killed', coveredBy: ['t1', 't2'], killedBy: ['t1'] },
        { id: '2', status: 'Survived', coveredBy: ['t1'] },
        { id: '3', status: 'NoCoverage' },
        { id: '4', status: 'Timeout', coveredBy: ['t2'] },
        { id: '5', status: 'CompileError' },
      ],
    },
  },
  testFiles: {
    'src/a.test.ts': { tests: [{ id: 't1', name: 'adds' }] },
    'src/a.integration.test.ts': { tests: [{ id: 't2', name: 'adds on mongo' }] },
  },
};

const layerOf = (file: string) => (file.includes('.integration.') ? 'component' as const : 'unit' as const);

describe('evidence from a mutation run', () => {
  it('counts each covered mutant once for each layer whose tests covered it, caught when a test of that layer killed it', () => {
    expect(evidenceOf(report, layerOf)).toEqual([
      { layer: 'unit', caught: true },
      { layer: 'component', caught: false },
      { layer: 'unit', caught: false },
      { layer: 'component', caught: true },
    ]);
  });

  it('takes a mutant that ran into a timeout as caught, since its tests could not pass it, and leaves out what no test covers or what did not compile', () => {
    const only = evidenceOf({ files: { 'src/b.ts': { mutants: [{ id: '9', status: 'Timeout', coveredBy: ['t1'] }, { id: '8', status: 'NoCoverage' }, { id: '7', status: 'RuntimeError', coveredBy: ['t1'] }] } }, testFiles: report.testFiles }, layerOf);
    expect(only).toEqual([{ layer: 'unit', caught: true }]);
  });

  it('leaves out the tests of a file whose layer no kept run says, rather than guessing one', () => {
    const known = (file: string) => (file === 'src/a.test.ts' ? 'unit' as const : undefined);
    expect(evidenceOf(report, known)).toEqual([
      { layer: 'unit', caught: true },
      { layer: 'unit', caught: false },
    ]);
  });
});

describe('mutants in code that runs as a module loads', () => {
  it('counts a mutant no single test covers, which every test was run against, for each layer of the run\'s tests', () => {
    const loaded = evidenceOf({ files: { 'src/c.ts': { mutants: [{ id: '6', status: 'Killed', killedBy: ['t2'] }, { id: '5', status: 'Survived' }] } }, testFiles: report.testFiles }, layerOf);
    expect(loaded).toEqual([
      { layer: 'unit', caught: false },
      { layer: 'component', caught: true },
      { layer: 'unit', caught: false },
      { layer: 'component', caught: false },
    ]);
  });
});

describe('the evidence kept across runs', () => {
  it('keeps a run as its counts per layer, with its area, commit and day', () => {
    expect(recordOf([{ layer: 'unit', caught: true }, { layer: 'unit', caught: false }, { layer: 'component', caught: true }], 'provision', 'abc123', '2026-11-20T10:00:00.000Z')).toEqual({
      area: 'provision', commit: 'abc123', at: '2026-11-20T10:00:00.000Z', layers: { unit: { caught: 1, missed: 1 }, component: { caught: 1, missed: 0 } },
    });
  });

  it('gives back each kept run\'s evidence, aged by the days since it ran', () => {
    const kept = [{ area: 'provision', commit: 'abc123', at: '2026-11-10T00:00:00.000Z', layers: { unit: { caught: 1, missed: 2 } } }];
    expect(evidenceFrom(kept, Date.parse('2026-11-20T00:00:00.000Z'))).toEqual([
      { layer: 'unit', caught: true, age: 10 },
      { layer: 'unit', caught: false, age: 10 },
      { layer: 'unit', caught: false, age: 10 },
    ]);
  });
});

describe('the faults a function\'s tests missed', () => {
  const unit = (id: string, file: string, line: number, endLine: number): Unit => ({ id, file, name: id, line, column: 1, start: 0, end: 0, ends: { line: endLine, column: 1 }, inTest: false });

  it('scores each function by the planted faults inside it its tests caught and missed, counting a timeout as caught and leaving out what no test ran', () => {
    const run: MutationReport = { files: { 'src/a.ts': { mutants: [
      { id: '1', status: 'Killed', coveredBy: ['t1'], location: { start: { line: 3, column: 1 } } },
      { id: '2', status: 'Timeout', coveredBy: ['t1'], location: { start: { line: 4, column: 1 } } },
      { id: '3', status: 'Survived', coveredBy: ['t1'], location: { start: { line: 5, column: 1 } } },
      { id: '4', status: 'NoCoverage', location: { start: { line: 5, column: 9 } } },
      { id: '5', status: 'Survived', coveredBy: ['t1'], location: { start: { line: 15, column: 1 } } },
    ] } } };
    const units = [unit('outer', 'packages/provision/src/a.ts', 1, 20), unit('inner', 'packages/provision/src/a.ts', 2, 6)];

    expect(scoresIn(run, 'packages/provision', units)).toEqual({ inner: { caught: 2, missed: 1 }, outer: { caught: 0, missed: 1 } });
  });

  it('names, for each function, the planted faults inside it that a test ran and let pass, by the innermost function around them', () => {
    const run: MutationReport = { files: { 'src/a.ts': { mutants: [
      { id: '1', status: 'Survived', coveredBy: ['t1'], location: { start: { line: 3, column: 5 } }, mutatorName: 'EqualityOperator', replacement: 'a !== b' },
      { id: '2', status: 'Survived', coveredBy: ['t1'], location: { start: { line: 12, column: 2 } }, mutatorName: 'BooleanLiteral', replacement: 'false' },
      { id: '3', status: 'Killed', coveredBy: ['t1'], killedBy: ['t1'], location: { start: { line: 4, column: 1 } } },
      { id: '4', status: 'NoCoverage', location: { start: { line: 5, column: 1 } } },
    ] } } };
    const units = [unit('outer', 'packages/provision/src/a.ts', 1, 20), unit('inner', 'packages/provision/src/a.ts', 2, 6)];

    expect(survivorsIn(run, 'packages/provision', units)).toEqual({
      inner: { survived: 1, examples: ['line 3: EqualityOperator → a !== b'] },
      outer: { survived: 1, examples: ['line 12: BooleanLiteral → false'] },
    });
  });
});

describe('the areas a mutation run can be recorded for', () => {
  it('names each report a Stryker config writes, so every run can be kept as evidence and no area waits on a report nothing writes', () => {
    const workspaces = [...new Set(Object.values(AREAS).map(({ workspace }) => workspace))];
    const written = workspaces.flatMap((workspace) => readdirSync(join(ROOT, workspace))
      .filter((name) => /^stryker(\.[a-z-]+)?\.config\.json$/.test(name))
      .map((name) => (JSON.parse(readFileSync(join(ROOT, workspace, name), 'utf8')) as { jsonReporter: { fileName: string } }).jsonReporter.fileName)
      .map((fileName) => relative(ROOT, resolve(ROOT, workspace, fileName))));

    expect(written.sort()).toEqual(Object.values(AREAS).map(({ report }) => report).sort());
  });
});

