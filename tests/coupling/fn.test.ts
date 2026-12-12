import { describe, expect, it } from 'vitest';
import { HELP, SAVE, site, STORE, unit } from './code-fixture.js';
import type { Graph } from './graph.js';
import { functionsNamed, scan, USAGE, type ScanWorld } from './fn.js';
import { judgeWith, NO_EVIDENCE, type Evidence } from './judging.js';

const graph: Graph = {
  units: {
    module: unit('module', SAVE, '(module)'),
    save: unit('save', SAVE, 'save', { line: 3 }),
    saveAll: unit('saveAll', SAVE, 'saveAll', { line: 9 }),
    keep: unit('keep', SAVE, 'keep', { line: 12 }),
    help: unit('help', HELP, 'help'),
    handOverOne: unit('handOverOne', STORE, 'handOver', { line: 4 }),
    handOverTwo: unit('handOverTwo', STORE, 'handOver', { line: 20 }),
    raw: unit('raw', STORE, 'Records.raw', { line: 30 }),
  },
  edges: [],
  unresolved: [], unmatched: [], records: [],
};

describe('scanning named functions', () => {
  const SAVE_TEST = 'apps/backend/src/projects/services/save.test.ts';
  const OTHER_TEST = 'apps/backend/src/projects/services/other.test.ts';
  const scanned: Graph = {
    units: {
      save: unit('save', SAVE, 'save', { line: 3 }),
      help: unit('help', HELP, 'help'),
      orphan: unit('orphan', SAVE, 'orphan', { line: 9 }),
      quiet: unit('quiet', SAVE, 'quiet', { line: 12, noBehaviour: true }),
      saves: unit('saves', SAVE_TEST, '(anonymous)', { inTest: true }),
      other: unit('other', OTHER_TEST, '(anonymous)', { inTest: true }),
    },
    edges: [
      { from: 'saves', site: site(SAVE_TEST, 2), to: ['save'], through: 'call' },
      { from: 'save', site: site(SAVE, 4), to: ['help'], through: 'call' },
    ],
    unresolved: [], unmatched: [], records: [],
  };
  const unitRun: Evidence = { ...NO_EVIDENCE, runs: [{ test: SAVE_TEST, layer: 'unit', units: ['save', 'help'], links: [`${SAVE}:4`] }] };

  const world = (evidence: Evidence, passes = true) => {
    const said: string[] = [];
    const ran: string[][] = [];
    const scanWorld: ScanWorld = {
      graph: () => scanned,
      tests: () => [SAVE_TEST, OTHER_TEST],
      run: (tests) => { ran.push([...tests]); return Promise.resolve(passes); },
      judge: (units) => judgeWith(scanned, evidence, { units }),
      say: (line) => said.push(line),
    };
    return { scanWorld, said, ran };
  };

  it('runs only the tests that reach the function, judges it, and passes it', async () => {
    const { scanWorld, said, ran } = world(unitRun);

    expect(await scan([`${SAVE}#save`], scanWorld)).toBe(0);
    expect(ran).toEqual([[SAVE_TEST]]);
    expect(said).toEqual([
      `references reach 1 test files, which run: ${SAVE_TEST}`,
      [`${SAVE}:3 save`, `  run by ${SAVE_TEST} (unit); confidence 0.50`, '  calls:', `    ${SAVE}:4 logic to ${HELP}#help: proven by ${SAVE_TEST} (unit)`, '  passes'].join('\n'),
    ]);
  });

  it('fails when the tests it ran fail, though the judge passes the function', async () => {
    const { scanWorld } = world(unitRun, false);

    expect(await scan([`${SAVE}#save`], scanWorld)).toBe(1);
  });

  it('judges from kept proofs alone with --no-run, refusing a function no test runs with what would clear it', async () => {
    const { scanWorld, said, ran } = world(unitRun);

    expect(await scan([`${SAVE}#orphan`, '--no-run'], scanWorld)).toBe(1);
    expect(ran).toEqual([]);
    expect(said).toEqual([
      '--no-run: judged from the proofs kept from earlier runs only',
      [`${SAVE}:9 orphan`, '  run by no test; confidence 0.00', '  calls: none', '  refused: no test runs it; cleared by a unit test that runs it, what it calls faked in the same process'].join('\n'),
    ]);
  });

  it('runs nothing when no test reaches the function, and says code without behaviour is not judged', async () => {
    const { scanWorld, said, ran } = world(unitRun);

    expect(await scan([`${SAVE}#quiet`], scanWorld)).toBe(0);
    expect(ran).toEqual([]);
    expect(said).toEqual(['references reach no test file, so nothing runs', `${SAVE}:12 quiet\n  not judged: the coupler judges only code with behaviour outside tests`]);
  });

  it('refuses a name the code does not hold with the nearest ones, and what is not an option, running and judging nothing', async () => {
    const { scanWorld, said, ran } = world(unitRun);

    expect(await scan([`${SAVE}#sav`], scanWorld)).toBe(1);
    expect(await scan([`${SAVE}#save`, '--fast'], scanWorld)).toBe(1);
    expect(await scan([], scanWorld)).toBe(1);
    expect(ran).toEqual([]);
    expect(said).toEqual([
      `${SAVE}#sav: ${SAVE} holds no function sav`,
      `  nearest: ${SAVE}#save, ${SAVE}#orphan, ${SAVE}#quiet`,
      `--fast: not an option of ${USAGE}`,
      USAGE,
    ]);
  });
});

describe('the functions a person names to scan', () => {
  it('finds a function by its file and name, every one of that name in the file, and a method by its own name', () => {
    expect(functionsNamed(graph, [`${SAVE}#save`, `${STORE}#handOver`, `${STORE}#raw`])).toEqual({
      found: [
        { asked: `${SAVE}#save`, units: [graph.units.save] },
        { asked: `${STORE}#handOver`, units: [graph.units.handOverOne, graph.units.handOverTwo] },
        { asked: `${STORE}#raw`, units: [graph.units.raw] },
      ],
      missing: [],
    });
  });

  it('refuses a name the file does not hold, listing the file\'s functions nearest to it', () => {
    expect(functionsNamed(graph, [`${SAVE}#sav`])).toEqual({ found: [], missing: [{ asked: `${SAVE}#sav`, why: `${SAVE} holds no function sav`, near: [`${SAVE}#save`, `${SAVE}#saveAll`, `${SAVE}#keep`] }] });
  });

  it('names each near function once, however many share its name', () => {
    expect(functionsNamed(graph, [`${STORE}#handOvr`]).missing[0]!.near).toEqual([`${STORE}#handOver`, `${STORE}#Records.raw`]);
  });

  it('refuses a file the graph does not hold, listing where a function of that name is', () => {
    expect(functionsNamed(graph, ['apps/backend/src/projects/save.ts#help'])).toEqual({ found: [], missing: [{ asked: 'apps/backend/src/projects/save.ts#help', why: 'the code graph holds no file apps/backend/src/projects/save.ts', near: [`${HELP}#help`, SAVE] }] });
  });

  it('refuses what is not a file and a function', () => {
    expect(functionsNamed(graph, [SAVE])).toEqual({ found: [], missing: [{ asked: SAVE, why: 'name a function as <file>#<function>', near: [] }] });
  });
});
