import { describe, expect, it } from 'vitest';
import type { Tier } from '../lib/timings.js';
import { site, unit } from './code-fixture.js';
import type { Graph } from './graph.js';
import type { Change, ShellReaders } from './impact.js';
import { planReached, reachedSaid, runReached, sinceAsked, type ReachedAsked, type ReachedPlan, type ReachedWorld } from './reached.js';

const LIB = 'apps/backend/src/a/lib.ts';
const LONE = 'apps/backend/src/a/lone.ts';
const UNIT = 'apps/backend/src/a/lib.test.ts';
const COMPONENT = 'packages/provision/src/lib.component.test.ts';
const INTEGRATION = 'apps/backend/src/a/lib.integration.test.ts';
const OTHER = 'apps/backend/src/b/other.test.ts';
const UNHELD = 'tests/lib/gates.test.ts';
const ROOT_STEP = 'tests/root-steps/mongo.container.test.ts';
const BATS_RUNNER = 'tests/lib/scripts-bats.test.ts';

const spans = (id: string, file: string, name: string, inTest = false) => unit(id, file, name, { line: 1, ends: { line: 9, column: 1 }, inTest });
const calls = (from: string, file: string, to: string) => ({ from, site: site(file, 2), to: [to], through: 'call' as const });
const graph: Graph = {
  units: { lib: spans('lib', LIB, 'lib'), lone: spans('lone', LONE, 'lone'), unit: spans('unit', UNIT, 'a', true), component: spans('component', COMPONENT, 'b', true), integration: spans('integration', INTEGRATION, 'c', true), other: spans('other', OTHER, 'd', true) },
  edges: [calls('integration', INTEGRATION, 'lib'), calls('component', COMPONENT, 'lib'), calls('unit', UNIT, 'lib')],
  unresolved: [], unmatched: [], records: [],
};
const none: Change = { whole: [], lines: {}, removedAfter: {} };
const planned = [UNIT, COMPONENT, INTEGRATION, OTHER, UNHELD];
const shell: ShellReaders = { referencing: () => [], read: () => '', importers: (files) => (files.includes(LIB) ? [UNHELD] : []), naming: () => [], using: () => none, configured: () => [] };
const asked = (more: Partial<ReachedAsked>): ReachedAsked => ({
  graph, change: none, planned, tierFiles: [...planned, ROOT_STEP, BATS_RUNNER], suites: [], shell, wholeCheckout: [], ...more,
});
const lines = (file: string): Change['lines'] => ({ [file]: [[2, 2]] });
const layersOf = (plan: ReachedPlan) => plan.layers.map(({ layer, files, of }) => [layer, files, of]);
const said = (plan: ReachedPlan): string => reachedSaid(plan, 'main (4288e2cca123)').join('\n');

describe('what a worker\'s change reaches', () => {
  it('is the test files the coupler\'s plan names, grouped by layer, cheapest first, each with how many the layer has', () => {
    const plan = planReached(asked({ change: { ...none, lines: lines(LIB) } }));
    expect(layersOf(plan)).toEqual([['unit', [UNIT, UNHELD], 4], ['component', [COMPONENT], 1], ['integration', [INTEGRATION], 1]]);
    expect(plan.forcing).toEqual([]);
  });

  it('leaves out a test file the code graph does not hold that imports nothing changed', () => {
    expect(layersOf(planReached(asked({ change: { ...none, lines: lines(LONE) } })))).toEqual([]);
  });

  it('is said before anything runs: each layer\'s share, and what reaches each changed file', () => {
    const told = said(planReached(asked({ change: { ...none, lines: { ...lines(LIB), ...lines(LONE) } } })));
    expect(told).toContain('2 files changed since main (4288e2cca123)');
    expect(told).toContain(`${LIB}: reached by 4 test files: ${INTEGRATION}, ${UNIT}, ${COMPONENT}, ${UNHELD}`);
    expect(told).toContain(`${LONE}: no test file reaches it`);
    expect(told).toContain('unit: 2 of 4 files');
    expect(told).toContain('component: 1 of 1 files');
  });

  it('does not hold the tests that read the whole checkout, and says in one line how many are left to ship, but for one the change reaches by itself', () => {
    const wholeCheckout = [OTHER, INTEGRATION];
    const elsewhere = planReached(asked({ wholeCheckout, change: { ...none, whole: ['docs/runbook.md'] } }));
    expect(layersOf(elsewhere)).toEqual([]);
    expect(said(elsewhere)).toContain('2 test files read the whole checkout and are left to ship');
    const reaching = planReached(asked({ wholeCheckout, change: { ...none, lines: lines(LIB) } }));
    expect(layersOf(reaching)).toEqual([['unit', [UNIT, UNHELD], 4], ['component', [COMPONENT], 1], ['integration', [INTEGRATION], 1]]);
    expect(said(reaching)).toContain('1 test file reads the whole checkout and is left to ship');
    expect(said(planReached(asked({ wholeCheckout, change: { ...none, lines: lines('package.json') } })))).not.toContain('left to ship');
  });

  it('always holds a changed test file, also one of a folder the plan leaves out, and the shell units for a script they run', () => {
    expect(layersOf(planReached(asked({ change: { ...none, whole: [ROOT_STEP] } })))).toEqual([['container', [ROOT_STEP], 1]]);
    expect(layersOf(planReached(asked({ change: { ...none, whole: ['scripts/tests/setup.bats'] } })))).toEqual([['unit', [BATS_RUNNER], 4]]);
    const inBats = { ...shell, referencing: (literal: string) => (literal === 'setup.sh' ? ['scripts/tests/setup.bats'] : []) };
    expect(layersOf(planReached(asked({ shell: inBats, change: { ...none, whole: ['scripts/setup.sh'] } })))).toEqual([['unit', [BATS_RUNNER], 4]]);
  });

  it('is every file of every layer where the plan cannot narrow, naming each changed file that forces it and why, and none that does not', () => {
    const plan = planReached(asked({ change: { ...none, whole: ['scripts/lonely.sh'], lines: { ...lines('package.json'), ...lines(LIB) } } }));
    expect(layersOf(plan)).toEqual([['unit', [OTHER, UNIT, UNHELD, BATS_RUNNER].sort(), 4], ['component', [COMPONENT], 1], ['container', [ROOT_STEP], 1], ['integration', [INTEGRATION], 1]]);
    const manifest = 'package.json, which decides the packages every workspace runs with, and no import says which';
    expect(plan.forcing).toEqual(['scripts/lonely.sh, which no test runs', manifest]);
    const told = said(plan);
    expect(told).toContain(`every layer runs in full, since the plan cannot narrow scripts/lonely.sh, which no test runs; ${manifest}`);
    expect(told).toContain('unit: all 4 files');
  });

  it('says which changed files reach nothing: what no tier test reads, and what is gone with nothing left that names it', () => {
    const old = 'apps/backend/src/a/old.ts';
    const told = said(planReached(asked({ change: { ...none, whole: ['.gitleaksignore'], gone: [old] } })));
    expect(told).toContain('2 files changed since');
    expect(told).toContain('.gitleaksignore: read by no tier test file');
    expect(told).toContain(`${old}: gone, and no test file reaches what still names it`);
    expect(told).toContain('no tier test file runs');
    const named = { ...shell, referencing: (literal: string) => (literal === old ? [OTHER] : []), read: () => `read('${old}')` };
    const plan = planReached(asked({ shell: named, change: { ...none, gone: [old] } }));
    expect(layersOf(plan)).toEqual([['unit', [OTHER], 4]]);
    expect(said(plan)).toContain(`${old}: gone, and what still names it is reached by 1 test file: ${OTHER}`);
  });

  it('keeps which scripts of a package.json changed, so one no test runs reaches nothing', () => {
    expect(layersOf(planReached(asked({ change: { ...none, lines: lines('package.json'), scripts: { 'package.json': ['dev'] } } })))).toEqual([]);
  });

  it('names the live and VM suites it reaches as the soak\'s, and where one is named for want of a kept proof, how one is kept', () => {
    const suites = [
      { suite: 'v1-live', because: `${LIB}, which it ran on 4288e2cca123, changed` },
      { suite: 'mesh-live', because: `${LIB} changed, and it keeps no proof of what it runs`, noProof: 'it keeps no proof of what it runs' },
    ];
    const told = said(planReached(asked({ change: { ...none, lines: lines(LIB) }, suites })));
    expect(told).toContain('the soak\'s, not run here:');
    expect(told).toContain(`v1-live: ${LIB}, which it ran on 4288e2cca123, changed`);
    expect(told).toContain('mesh-live is named because no kept proof says what it runs, not because it is known to run the change; npm run soak, which the owner asks for, keeps the proof of a suite it can measure');
    expect(said(planReached(asked({ change: { ...none, lines: lines(LIB) } })))).toContain('no live or VM suite is reached');
  });
});

describe('the run of what a change reaches', () => {
  const ran = async (plan: ReachedPlan, failing?: Tier, named: string[] = []) => {
    const began: string[] = [];
    const told: string[] = [];
    const world: ReachedWorld = { files: async (layer, files) => { began.push(`${layer}: ${files.join(' ')}`); return layer !== failing; }, whole: (layer) => { began.push(`${layer} in full`); return layer !== failing; }, failed: () => named, say: (line) => { told.push(line); } };
    return { code: await runReached(plan, world), began, told: told.join('\n') };
  };

  it('runs each layer once the one below passed, and names the failing file, how to run it alone and the layers that did not run', async () => {
    const plan = planReached(asked({ change: { ...none, lines: lines(LIB) } }));
    expect(await ran(plan)).toMatchObject({ code: 0, began: [`unit: ${UNIT} ${UNHELD}`, `component: ${COMPONENT}`, `integration: ${INTEGRATION}`] });
    const failed = await ran(plan, 'component', [COMPONENT]);
    expect(failed).toMatchObject({ code: 1, began: [`unit: ${UNIT} ${UNHELD}`, `component: ${COMPONENT}`] });
    expect(failed.told).toContain('the component layer failed, so integration did not run');
    expect(failed.told).toContain('cd packages/provision && npx vitest run --project component src/lib.component.test.ts');
    expect((await ran(plan, 'integration')).told).toContain('the integration layer failed naming no test file: what it said is above');
  });

  it('runs a full plan through each layer\'s own command, and nothing when nothing is reached', async () => {
    expect((await ran(planReached(asked({ change: { ...none, lines: lines('package.json') } })))).began).toEqual(['unit in full', 'component in full', 'container in full', 'integration in full']);
    expect(await ran(planReached(asked({})))).toMatchObject({ code: 0, began: [] });
  });
});

describe('what the change is measured from', () => {
  it('is main unless --since names another ref, and nothing else is taken', () => {
    expect(sinceAsked([])).toEqual({ ref: 'main' });
    expect(sinceAsked(['--since', 'HEAD~2'])).toEqual({ ref: 'HEAD~2' });
    expect(sinceAsked(['--since'])).toEqual({ refused: 'npm run test:reached -- [--since <ref>]' });
    expect(sinceAsked(['src/a.test.ts'])).toEqual({ refused: 'npm run test:reached -- [--since <ref>]' });
  });
});
