import { describe, expect, it } from 'vitest';
import type { Blocked } from '@koala/coupling';
import type { Tier } from '../lib/timings.js';
import { site, unit } from './code-fixture.js';
import type { Graph } from './graph.js';
import type { Change, ShellReaders } from './impact.js';
import type { Refusals } from './judging.js';
import type { Configured } from './test-configs.js';
import { couldRun, planReached, reachedSaid, runReached, sinceAsked, type ReachedAsked, type ReachedPlan, type ReachedWorld } from './reached.js';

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
const NOT_PROVEN = { functions: new Map(), files: new Map(), proven: new Set<string>() };
const asked = (more: Partial<ReachedAsked>): ReachedAsked => ({
  graph, change: none, planned, tierFiles: [...planned, ROOT_STEP, BATS_RUNNER], suites: [], shell, wholeCheckout: [],
  ran: NOT_PROVEN, before: () => '', setups: { optional: new Set(), starts: () => [] }, usual: () => undefined, ...more,
});
const lines = (file: string): Change['lines'] => ({ [file]: [[2, 2]] });
const layersOf = (plan: ReachedPlan) => plan.layers.map(({ layer, files, of }) => [layer, files, of]);
const said = (plan: ReachedPlan): string => reachedSaid(plan, 'main (4288e2cca123)').join('\n');

describe('what a worker\'s change reaches', () => {
  it('is the test files the coupler\'s plan names, grouped by layer, cheapest first, each with how many the layer has', () => {
    const plan = planReached(asked({ change: { ...none, lines: lines(LIB) } }));
    expect(layersOf(plan)).toEqual([['unit', [UNIT, UNHELD], 4], ['component', [COMPONENT], 1], ['integration', [INTEGRATION], 1]]);
    expect(plan.beyond).toEqual([]);
  });

  it('leaves out a test file the code graph does not hold that imports nothing changed', () => {
    expect(layersOf(planReached(asked({ change: { ...none, lines: lines(LONE) } })))).toEqual([]);
  });

  it('is said before anything runs: each layer\'s share, and what reaches each changed file', () => {
    const told = said(planReached(asked({ change: { ...none, lines: { ...lines(LIB), ...lines(LONE) } } })));
    expect(told).toContain('2 files changed since main (4288e2cca123)');
    expect(told).toContain(`${LIB}: from the code graph, since no kept proof ran lib: 4 test files: ${INTEGRATION}, ${UNIT}, ${COMPONENT}, ${UNHELD}`);
    expect(told).toContain(`${LONE}: no kept proof ran lone, and no test file reaches it`);
    expect(told).toContain('unit: 2 of 4 files (2 from the code graph)');
    expect(told).toContain('component: 1 of 1 files (1 from the code graph)');
  });

  it('does not hold the tests that read the whole checkout, and says in one line how many are left to ship, but for one the change reaches by itself', () => {
    const wholeCheckout = [OTHER, INTEGRATION];
    const elsewhere = planReached(asked({ wholeCheckout, change: { ...none, whole: ['docs/runbook.md'] } }));
    expect(layersOf(elsewhere)).toEqual([]);
    expect(said(elsewhere)).toContain('2 test files read the whole checkout and are left to ship');
    const reaching = planReached(asked({ wholeCheckout, change: { ...none, lines: lines(LIB) } }));
    expect(layersOf(reaching)).toEqual([['unit', [UNIT, UNHELD], 4], ['component', [COMPONENT], 1], ['integration', [INTEGRATION], 1]]);
    expect(said(reaching)).toContain('1 test file reads the whole checkout and is left to ship');
  });

  it('always holds a changed test file, also one of a folder the plan leaves out, and the shell units for a script they run', () => {
    expect(layersOf(planReached(asked({ change: { ...none, whole: [ROOT_STEP] } })))).toEqual([['container', [ROOT_STEP], 1]]);
    expect(layersOf(planReached(asked({ change: { ...none, whole: ['scripts/tests/setup.bats'] } })))).toEqual([['unit', [BATS_RUNNER], 4]]);
    const inBats = { ...shell, referencing: (literal: string) => (literal === 'setup.sh' ? ['scripts/tests/setup.bats'] : []) };
    expect(layersOf(planReached(asked({ shell: inBats, change: { ...none, whole: ['scripts/setup.sh'] } })))).toEqual([['unit', [BATS_RUNNER], 4]]);
  });

  it('never widens to every file: for what decides the packages of every workspace it is one quick file of each layer nothing else of the plan runs, said to be a smoke run and no proof', () => {
    const usual = (test: string): number | undefined => ({ [UNHELD]: 1, [UNIT]: 5 })[test];
    const alone = planReached(asked({ usual, change: { ...none, lines: lines('package.json') } }));
    expect(layersOf(alone)).toEqual([['unit', [UNHELD], 4], ['component', [COMPONENT], 1], ['container', [ROOT_STEP], 1], ['integration', [INTEGRATION], 1]]);
    expect(alone.beyond).toEqual([{ layer: 'unit', count: 3 }]);
    const told = said(alone);
    expect(told).toContain('package.json: every test file runs with it, so no proof can say which it breaks');
    expect(told).toContain('unit: 1 of 4 files (1 as a smoke run)');
    expect(told).toContain(`a smoke run, not proof, one file of each layer that runs with a changed setup and has no other file here: ${UNHELD}, ${COMPONENT}, ${ROOT_STEP}, ${INTEGRATION}`);
    const beside = planReached(asked({ usual, change: { ...none, lines: { ...lines('package.json'), ...lines(LIB) } } }));
    expect(layersOf(beside)).toEqual([['unit', [UNIT, UNHELD], 4], ['component', [COMPONENT], 1], ['container', [ROOT_STEP], 1], ['integration', [INTEGRATION], 1]]);
    expect(beside.smoke).toEqual([ROOT_STEP]);
  });

  it('runs nothing for a script no test runs, says why, and leaves every file the graph would run for it to ship', () => {
    const plan = planReached(asked({ change: { ...none, whole: ['scripts/lonely.sh'] } }));
    expect(layersOf(plan)).toEqual([]);
    expect(said(plan)).toContain('scripts/lonely.sh: no kept proof ran it and the code graph cannot narrow it (scripts/lonely.sh, which no test runs), so what it breaks is left to ship');
    expect(said(plan)).toContain('the code graph could reach 4 unit, 1 component, 1 container, 1 integration files more, left to ship');
  });

  it('says which changed files reach nothing: what no tier test reads, and what is gone with nothing left that names it', () => {
    const old = 'apps/backend/src/a/old.ts';
    const told = said(planReached(asked({ change: { ...none, whole: ['.gitleaksignore'], gone: [old] } })));
    expect(told).toContain('2 files changed since');
    expect(told).toContain('.gitleaksignore: read by no tier test file');
    expect(told).toContain(`${old}: gone, no kept proof ran it, and no test file reaches what still names it`);
    expect(told).toContain('no tier test file runs');
    const proven = planReached(asked({ ran: { ...NOT_PROVEN, files: new Map([[old, new Set([OTHER])]]) }, change: { ...none, gone: [old] } }));
    expect(said(proven)).toContain(`${old}: gone, from kept proofs that ran it: 1 test file: ${OTHER}`);
    const named = { ...shell, referencing: (literal: string) => (literal === old ? [OTHER] : []), read: () => `read('${old}')` };
    const plan = planReached(asked({ shell: named, change: { ...none, gone: [old] } }));
    expect(layersOf(plan)).toEqual([['unit', [OTHER], 4]]);
    expect(said(plan)).toContain(`${old}: gone, from the code graph, since no kept proof ran it: 1 test file: ${OTHER}`);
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

describe('what a change runs by the proofs kept of what test files ran', () => {
  const FRESH = 'apps/backend/src/a/fresh.ts';
  const at = (id: string, file: string, name: string, line: number) => unit(id, file, name, { line, ends: { line: line + 8, column: 1 } });
  const ranBy = (functions: Record<string, string[]>, files: Record<string, string[]> = {}): ReachedAsked['ran'] => ({
    functions: new Map(Object.entries(functions).map(([id, tests]) => [id, new Set(tests)])),
    files: new Map(Object.entries(files).map(([file, tests]) => [file, new Set(tests)])),
    proven: new Set([...planned, ROOT_STEP]),
  });
  const configured: Configured[] = ['unit', 'component', 'container', 'integration'].map((project) => ({ config: 'apps/backend/vitest.config.ts', workspace: 'apps/backend', project, names: ['tests/tiers/guard.ts', 'tests/tiers/reporter.ts', 'apps/backend/minio-setup.ts'], loaded: ['tests/tiers/guard.ts'] }));

  it('is the files that ran the changed function, one the graph misses too, and what else the graph could reach is counted per layer and left to ship', () => {
    const plan = planReached(asked({ change: { ...none, lines: lines(LIB) }, ran: ranBy({ lib: [COMPONENT, OTHER, 'tests/v1-live.ts'] }) }));
    expect(layersOf(plan)).toEqual([['unit', [OTHER], 4], ['component', [COMPONENT], 1]]);
    expect(plan.beyond).toEqual([{ layer: 'unit', count: 2 }, { layer: 'integration', count: 1 }]);
    const told = said(plan);
    expect(told).toContain(`${LIB}: from kept proofs that ran lib: 2 test files: ${OTHER}, ${COMPONENT}`);
    expect(told).toContain('unit: 1 of 4 files (1 from kept proofs)');
    expect(told).toContain('the code graph could reach 2 unit, 1 integration files more, left to ship');
  });

  it('plans from the graph only the changed function no kept proof ran, by name, and goes no further than callers whose proofs say who runs them', () => {
    const grown: Graph = { ...graph, units: { ...graph.units, fresh: at('fresh', LIB, 'fresh', 11), deep: at('deep', FRESH, 'deep', 1) }, edges: [...graph.edges, calls('lib', LIB, 'fresh'), calls('fresh', LIB, 'deep')] };
    const change = { ...none, whole: [FRESH], lines: { [LIB]: [[12, 12]] as const } };
    const plan = planReached(asked({ graph: grown, change, ran: ranBy({ lib: [COMPONENT] }) }));
    expect(layersOf(plan)).toEqual([['unit', [UNHELD], 4], ['component', [COMPONENT], 1]]);
    expect(said(plan)).toContain(`${LIB}: from the code graph, since no kept proof ran fresh, up to lib, whose kept proofs say who runs it: 2 test files: ${COMPONENT}, ${UNHELD}`);
    expect(said(plan)).toContain(`${FRESH}: from the code graph, since no kept proof ran deep, up to lib, whose kept proofs say who runs it: 2 test files`);
  });

  it('takes the innermost function a changed line stands in, so a file that ran only the one around it is not named', () => {
    const inner: Graph = { ...graph, units: { ...graph.units, inner: unit('inner', LIB, 'inner', { line: 2, ends: { line: 3, column: 1 } }) } };
    expect(layersOf(planReached(asked({ graph: inner, change: { ...none, lines: lines(LIB) }, ran: ranBy({ lib: [OTHER], inner: [UNIT] }) })))).toEqual([['unit', [UNIT], 4]]);
  });

  it('is, for a value a file makes on load, whatever loaded the file, and nothing for a line that runs nothing', () => {
    const change = { ...none, lines: { [LIB]: [[20, 20]] as const } };
    const ran = ranBy({ lib: [COMPONENT] }, { [LIB]: [UNIT, COMPONENT] });
    const value = planReached(asked({ change, ran, before: () => '', shell: { ...shell, read: () => 'export const LIMIT = 3;' } }));
    expect(layersOf(value)).toEqual([['unit', [UNIT], 4], ['component', [COMPONENT], 1]]);
    expect(said(value)).toContain(`${LIB}: from kept proofs that loaded it, since what it makes on load changed: 2 test files`);
    const type = planReached(asked({ change, ran, before: () => '', shell: { ...shell, read: () => 'export type Limit = 3;' } }));
    expect(layersOf(type)).toEqual([]);
    expect(said(type)).toContain(`${LIB}: only lines that run nothing by themselves changed`);
  });

  it('is the functions that use an import that now comes from elsewhere', () => {
    const change = { ...none, lines: { [LIB]: [[20, 20]] as const } };
    const plan = planReached(asked({ change, ran: ranBy({ lib: [OTHER] }), before: () => "import { a } from './a.js';\nexport const lib = () => a();", shell: { ...shell, read: () => "import { a } from './b.js';\nexport const lib = () => a();" } }));
    expect(layersOf(plan)).toEqual([['unit', [OTHER], 4]]);
  });

  it('is, for a test helper, whose functions no proof records, the files that ran any of it', () => {
    const helper = 'tests/lib/stuck-watch.ts';
    const plan = planReached(asked({ change: { ...none, lines: lines(helper) }, ran: ranBy({}, { [helper]: [OTHER, INTEGRATION] }) }));
    expect(layersOf(plan)).toEqual([['unit', [OTHER], 4], ['integration', [INTEGRATION], 1]]);
    expect(said(plan)).toContain(`${helper}: from kept proofs that ran any of it: 2 test files`);
  });

  it('takes no proof that a setup every test file loads was loaded: it is the files that use it themselves, and a smoke file for each layer left without one', () => {
    const guard = 'tests/tiers/guard.ts';
    const importers = (): string[] => [guard, UNIT];
    const plan = planReached(asked({ shell: { ...shell, importers, configured: () => configured }, change: { ...none, lines: lines(guard) }, ran: ranBy({}, { [guard]: [...planned, ROOT_STEP] }) }));
    expect(layersOf(plan)).toEqual([['unit', [UNIT], 4], ['component', [COMPONENT], 1], ['container', [ROOT_STEP], 1], ['integration', [INTEGRATION], 1]]);
    expect(plan.smoke).toEqual([ROOT_STEP, INTEGRATION]);
    expect(said(plan)).toContain(`${guard}: every test file under apps/backend/vitest.config.ts loads it, so no proof can say which it breaks`);
  });

  it('is the test files that call the function themselves, not every file, where every test file ran the function because a setup runs it', () => {
    const shared = { ...shell, importers: () => ['tests/tiers/guard.ts'], configured: () => configured };
    const inBackend = [UNIT, INTEGRATION, OTHER, UNHELD, ROOT_STEP];
    const plan = planReached(asked({ shell: shared, change: { ...none, lines: lines(LIB) }, ran: { ...ranBy({ lib: inBackend }), proven: new Set(inBackend) } }));
    expect(layersOf(plan)).toEqual([['unit', [UNIT], 4], ['component', [COMPONENT], 1], ['container', [ROOT_STEP], 1], ['integration', [INTEGRATION], 1]]);
    expect(plan.smoke).toEqual([ROOT_STEP]);
    expect(said(plan)).toContain(`${LIB}: from the code graph, the test files that call lib themselves: 3 test files`);
    expect(said(plan)).toContain(`${LIB}: every test file under apps/backend/vitest.config.ts loads it, so no proof can say which it breaks`);
  });

  it('smokes a layer the graph names whole for code no proof ran, instead of running it', () => {
    const compose = 'docker-compose.yml';
    const everyUnit = [OTHER, UNIT, UNHELD, BATS_RUNNER].sort();
    const plan = planReached(asked({ planned: [...planned, BATS_RUNNER], change: { ...none, whole: [compose] }, usual: (test) => (test === OTHER ? 1 : 2), shell: { ...shell, referencing: (literal) => (literal === compose ? everyUnit : []) } }));
    expect(layersOf(plan)).toEqual([['unit', [OTHER], 4]]);
    expect(plan.beyond).toEqual([{ layer: 'unit', count: 3 }]);
    expect(plan.leftOut).toEqual(everyUnit.filter((test) => test !== OTHER));
    expect(said(plan)).toContain(`${compose}: no kept proof ran any of it, and the code graph names all 4 unit files, which are left to ship but for a smoke run`);
  });

  it('keeps what the proofs say of a file only the run around the tests loads, such as a reporter', () => {
    const reporter = 'tests/tiers/reporter.ts';
    const plan = planReached(asked({ shell: { ...shell, importers: () => [reporter], configured: () => configured }, change: { ...none, lines: lines(reporter) }, ran: ranBy({}, { [reporter]: [OTHER] }) }));
    expect(layersOf(plan)).toEqual([['unit', [OTHER], 4], ['container', [ROOT_STEP], 1], ['integration', [INTEGRATION], 1]]);
    expect(said(plan)).toContain(`${reporter}: from kept proofs that ran any of it: 1 test file: ${OTHER}`);
  });

  it('smokes a setup only some files start with a file that starts it, and says when none does', () => {
    const minio = 'apps/backend/minio-setup.ts';
    const setups = { optional: new Set([minio]), starts: (test: string) => (test === INTEGRATION ? [minio] : []) };
    const change = { ...none, lines: lines(minio) };
    const under = { ...shell, importers: () => [minio], configured: () => configured };
    expect(layersOf(planReached(asked({ shell: under, change, setups })))).toEqual([['integration', [INTEGRATION], 1]]);
    const none_ = planReached(asked({ shell: under, change, setups: { ...setups, starts: () => [] } }));
    expect(layersOf(none_)).toEqual([]);
    expect(said(none_)).toContain(`${minio}: no kept proof ran any of it, no test file uses it itself, and no test file starts ${minio}`);
  });
});

describe('which tests still to run could run a changed function', () => {
  const grown: Graph = { ...graph, units: { ...graph.units, caller: spans('caller', 'apps/backend/src/a/caller.ts', 'caller') }, edges: [...graph.edges, calls('caller', 'apps/backend/src/a/caller.ts', 'lib'), calls('other', OTHER, 'caller')] };
  const plan = planReached(asked({ graph: grown, change: { ...none, whole: [ROOT_STEP], lines: { ...lines(LIB), ...lines(LONE) } }, ran: { functions: new Map([['lib', new Set([COMPONENT])]]), files: new Map(), proven: new Set(planned) } }));
  const toRun = [UNIT, COMPONENT, OTHER, UNHELD, ROOT_STEP];
  const could = (id: 'lib' | 'lone', tests = toRun) => couldRun(plan, grown, tests)(grown.units[id]!);

  it('is those planned for its file, those whose own file changed, and those the code graph says reach it, which a changed caller may lead there', () => {
    expect(could('lib')).toEqual([UNIT, COMPONENT, OTHER, ROOT_STEP]);
    expect(could('lib', [UNHELD])).toEqual([]);
  });

  it('is every one where neither the plan nor the graph knows any that reaches it, so a function handed to a library is not called certain before the tests that may run it', () => {
    expect(could('lone')).toEqual(toRun);
    expect(could('lone', [])).toEqual([]);
  });
});

describe('the run of what a change reaches', () => {
  const NOTHING_JUDGED: Refusals = { judged: 0, blocking: [], certain: [] };
  const ran = async (plan: ReachedPlan, failing?: Tier, named: string[] = [], judge: ReachedWorld['judge'] = () => NOTHING_JUDGED) => {
    const began: string[] = [];
    const told: string[] = [];
    const world: ReachedWorld = { files: async (layer, files) => { began.push(`${layer}: ${files.join(' ')}`); return layer !== failing; }, failed: () => named, judge, say: (line) => { told.push(line); } };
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

  it('runs only the named files where the graph alone would run every file, and nothing when nothing is reached', async () => {
    expect((await ran(planReached(asked({ change: { ...none, lines: lines('package.json') } })))).began).toEqual([`unit: ${UNIT}`, `component: ${COMPONENT}`, `container: ${ROOT_STEP}`, `integration: ${INTEGRATION}`]);
    expect(await ran(planReached(asked({})))).toMatchObject({ code: 0, began: [] });
  });

  const LOGIC: Blocked = { id: 'lib', file: LIB, name: 'lib', line: 1, reason: 'runs only at component; its logic needs a unit test', clears: 'a unit test that runs it, what it calls faked in the same process' };
  const LATE: Blocked = { id: 'lone', file: LONE, name: 'lone', line: 1, reason: 'no test runs it', clears: 'a test at any layer that runs it' };
  const reaching = () => planReached(asked({ change: { ...none, lines: lines(LIB) } }));

  it('says before anything runs that the coupler will judge the changed functions, and where the run then stops', () => {
    expect(said(reaching())).toContain('the coupler judges the changed functions before the first layer and after each one, by the rules ship\'s coupling step refuses by, and the run stops at the first refusal no test still to run could clear');
  });

  it('asks the coupler before the first layer and after each one, naming what is still to run, and passes when nothing is refused at the end', async () => {
    const toRun: string[][] = [];
    const judge: ReachedWorld['judge'] = (tests) => { toRun.push([...tests]); return { judged: 2, blocking: tests.length > 0 ? [LATE] : [], certain: [] }; };
    const { code, told } = await ran(reaching(), undefined, [], judge);
    expect(code).toBe(0);
    expect(toRun).toEqual([[UNIT, UNHELD, COMPONENT, INTEGRATION], [COMPONENT, INTEGRATION], [INTEGRATION], []]);
    expect(told).toContain('the coupler: 1 of 2 changed functions passes, 1 waits on a test still to run');
    expect(told).toContain('the coupler: 2 of 2 changed functions pass');
  });

  it('stops at the end of the layer that made a refusal certain, says it in the coupler\'s words with what clears it, and starts nothing more', async () => {
    const judge: ReachedWorld['judge'] = (tests) => ({ judged: 2, blocking: [LOGIC, LATE], certain: tests.includes(UNIT) ? [] : [LOGIC] });
    const { code, began, told } = await ran(reaching(), undefined, [], judge);
    expect(code).toBe(1);
    expect(began).toEqual([`unit: ${UNIT} ${UNHELD}`]);
    expect(told).toContain('the coupler refuses what no test still to run could clear, as ship\'s coupling step would, so component, integration did not run:');
    expect(told).toContain(`  ${LIB}:1 lib: runs only at component; its logic needs a unit test`);
    expect(told).toContain('cleared by a unit test that runs it, what it calls faked in the same process');
    expect(told).toContain(`npm run coupling:fn -- ${LIB}#lib --no-run`);
    expect(told).not.toContain(LONE);
  });

  it('refuses before any test runs what no planned test could clear, also where the change reaches no test at all', async () => {
    const judge: ReachedWorld['judge'] = () => ({ judged: 1, blocking: [LATE], certain: [LATE] });
    expect(await ran(reaching(), undefined, [], judge)).toMatchObject({ code: 1, began: [] });
    expect(await ran(planReached(asked({ change: { ...none, lines: lines(LONE) } })), undefined, [], judge)).toMatchObject({ code: 1, began: [] });
  });

  it('does not refuse at the end what a test left out of the plan could still clear, but names it as not settled here', async () => {
    const plan = { ...reaching(), leftOut: [OTHER] };
    const toRun: string[][] = [];
    const judge: ReachedWorld['judge'] = (tests) => { toRun.push([...tests]); return { judged: 1, blocking: [LATE], certain: [] }; };
    const { code, told } = await ran(plan, undefined, [], judge);
    expect(code).toBe(0);
    expect(toRun.at(-1)).toEqual([OTHER]);
    expect(told).toContain('not settled here, since a test file left to ship could still clear it:');
    expect(told).toContain(`  ${LONE}:1 lone: no test runs it`);
  });

  it('judges nothing after a layer that failed, and does not ask again when the coupler judges none of the change', async () => {
    let asks = 0;
    const counting = (judged: number): ReachedWorld['judge'] => () => { asks += 1; return { judged, blocking: [], certain: [] }; };
    expect((await ran(reaching(), 'unit', [UNIT], counting(1))).code).toBe(1);
    expect(asks).toBe(1);
    asks = 0;
    const { code, told } = await ran(reaching(), undefined, [], counting(0));
    expect(code).toBe(0);
    expect(asks).toBe(1);
    expect(told).toContain('the coupler judges no function this change touches');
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
