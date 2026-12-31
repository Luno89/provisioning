import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { proofStore } from '../coupling/artifacts.js';
import { changeBetween } from '../coupling/impact.js';
import { keepProofs } from '../coupling/proof-store.js';
import type { KeptProof } from '../coupling/proofs.js';
import { freshPlaces } from './fresh-places.js';
import { pushedGates, writeRecord } from './gate-runs.js';
import { shipPlanSince, soakPlanSince, suitesReaching } from './gate-since.js';
import { importersAmong, importsOf, referencingIn } from './imports.js';
import { GATED_STEPS, pushRefusal, suiteFileOf, type StepPassed, type StepPlacing } from './gates.js';

const aPlace = freshPlaces('gate-since-');
const NOW = new Date('2026-12-13T02:00:00.000Z');
const SHIPPED_AT = '2026-12-12T23:00:00.000Z';
const TIERS: NonNullable<StepPlacing['tiers']> = { full: false, files: 2, of: 5 };

function aRepo() {
  const repo = aPlace();
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=g@t', '-c', 'user.name=g', ...args], { encoding: 'utf8' }).trim();
  const write = (path: string, text: string) => { mkdirSync(join(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), text); };
  const commit = (files: Record<string, string>, message: string) => {
    for (const [path, text] of Object.entries(files)) write(path, text);
    git('add', '-A');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  write('.gitignore', 'node_modules/\n');
  write('tests/tsconfig.json', JSON.stringify({ compilerOptions: { module: 'esnext', moduleResolution: 'bundler', allowJs: true } }));
  write('packages/kit/package.json', JSON.stringify({ name: '@koala/kit', exports: { './testing/*': './testing/*.ts' } }));
  mkdirSync(join(repo, 'node_modules', '@koala'), { recursive: true });
  symlinkSync(join(repo, 'packages', 'kit'), join(repo, 'node_modules', '@koala', 'kit'));
  const suites = Object.fromEntries(GATED_STEPS.flatMap((step) => { const file = suiteFileOf(step.script); return file ? [[file, 'export {};\n']] : []; }));
  const base = commit({
    ...suites,
    'tests/v1-live.ts': "import { helper } from './lib/v1-helper.js';\nimport { stand } from '@koala/kit/testing/stand';\nhelper(); stand();\n",
    'tests/lib/v1-helper.ts': 'export const helper = () => 1;\n',
    'tests/lib/other.ts': 'export const other = () => 1;\n',
    'tests/browser-live.ts': 'export {};\n',
    'packages/kit/testing/stand.ts': 'export const stand = () => 1;\n',
    'apps/backend/src/ran.ts': 'export const ran = () => 1;\n',
    'apps/backend/src/never.ts': 'export const never = () => 1;\n',
    'apps/frontend/src/App.tsx': 'export const App = () => null;\n',
    'charts/koala/values.yaml': 'a: 1\n',
  }, 'base');
  writeRecord(repo, { commit: base, checked: GATED_STEPS.map((step) => ({ name: step.name, script: step.script, minutes: 1, at: SHIPPED_AT })) });
  const blob = (at: string, path: string) => git('rev-parse', `${at}:${path}`);
  const proof = (over: Partial<KeptProof>): KeptProof => ({ test: 'tests/v1-live.ts', at: SHIPPED_AT, passed: true, layer: 'vm', files: {}, ran: { 'apps/backend/src/ran.ts': blob(base, 'apps/backend/src/ran.ts') }, versions: {}, links: [], units: [], ...over });
  return { repo, git, commit, base, blob, proof };
}

const plan = (repo: string, commit: string, planned: string[] = []) => soakPlanSince(repo, commit, (base) => { planned.push(base); return TIERS; });

describe('what ship runs on a commit, each step from the nearest commit it passed on', () => {
  it('plans the merge lane alone, no live or VM suite', () => {
    const { repo, commit } = aRepo();
    const head = commit({ 'apps/backend/src/never.ts': 'export const never = () => 2;\n' }, 'code');
    expect(Object.keys(shipPlanSince(repo, head, () => TIERS))).toEqual(['setup:binaries', 'test:unit', 'lint', 'test:integration:coupled', 'test:coupling']);
  });

  it('runs the gather over what the coupler\'s plan reaches since the gather last passed, a suite whose kept proof ran the changed code, and leaves one that never ran it as it passed there', () => {
    const { repo, commit, base, proof } = aRepo();
    keepProofs(proofStore(repo), [proof({})], repo);
    const middle = commit({ 'apps/backend/src/never.ts': 'export const never = () => 2;\n' }, 'code the suite never ran');
    writeRecord(repo, { commit: middle, checked: [{ name: 'gather', script: 'test:integration:coupled', minutes: 1, at: NOW.toISOString(), scope: { ran: 'reaching', since: base, files: 2, of: 5 } }] });
    const head = commit({ 'apps/frontend/src/App.tsx': 'export const App = () => 1;\n' }, 'a page');
    const planned: string[] = [];
    const found = plan(repo, head, planned);

    expect(planned).toEqual([middle]);
    expect(found['test:integration:coupled']).toEqual({ ran: 'reaching', since: middle, files: 2, of: 5 });
    expect(found['test:v1-live']).toEqual({ ran: 'full', because: 'apps/frontend/src/App.tsx is not code its kept proof measured' });
    expect(found['test:browser-live']).toEqual({ ran: 'full', because: 'apps/backend/src/never.ts changed, and it keeps no proof of what it runs' });
    expect(found['lint']).toEqual({ ran: 'full', because: 'lint takes the whole checkout every time' });

    const backend = aRepo();
    keepProofs(proofStore(backend.repo), [backend.proof({})], backend.repo);
    const never = backend.commit({ 'apps/backend/src/never.ts': 'export const never = () => 2;\n' }, 'code the suite never ran');
    expect(plan(backend.repo, never)['test:v1-live']).toEqual({ ran: 'nothing', since: backend.base, passedAt: SHIPPED_AT });
    const again = backend.commit({ 'apps/backend/src/ran.ts': 'export const ran = () => 2;\n' }, 'code the suite ran');
    expect(plan(backend.repo, again)['test:v1-live']).toEqual({ ran: 'full', because: `apps/backend/src/ran.ts, which it ran on ${backend.base.slice(0, 12)}, changed` });
  });

  it('reruns the files that failed where the gather last ran and what the fix since reaches, carrying the files that passed there', () => {
    const { repo, commit } = aRepo();
    const failed = commit({ 'apps/backend/src/never.ts': 'export const never = () => 2;\n' }, 'code');
    const files = ['apps/backend/src/never.integration.test.ts'];
    writeRecord(repo, { commit: failed, failed: [{ name: 'gather', script: 'test:integration:coupled', at: NOW.toISOString(), why: [`${files[0]}: broke`], files }] });
    const fixed = commit({ 'apps/backend/src/never.ts': 'export const never = () => 3;\n' }, 'the fix');
    const asked: [string, readonly string[]][] = [];
    const found = shipPlanSince(repo, fixed, (base, also) => { asked.push([base, also]); return { full: false, files: 3, of: 5 }; });
    expect(asked).toEqual([[failed, files]]);
    expect(found['test:integration:coupled']).toEqual({ ran: 'reaching', since: failed, files: 3, of: 5, failed: files });
  });

  it('opens only the kept proofs of the suites it places, which on a store of every test\'s are few, so planning never holds them all beside the graph', () => {
    const { repo, commit, proof } = aRepo();
    keepProofs(proofStore(repo), [proof({})], repo);
    writeFileSync(join(proofStore(repo), 'apps_backend_src_a.test.ts.0123456789abcdef.json'), 'opened');
    const head = commit({ 'apps/backend/src/never.ts': 'export const never = () => 2;\n' }, 'code the suite never ran');
    expect(plan(repo, head)['test:v1-live']).toMatchObject({ ran: 'nothing' });
    expect(Object.keys(shipPlanSince(repo, head, () => TIERS))).toContain('test:integration:coupled');
  });

  it('reruns in full a step whose last run failed, and one no ancestor passed, saying which', () => {
    const { repo, commit } = aRepo();
    const failed = commit({ 'apps/backend/src/never.ts': 'export const never = () => 2;\n' }, 'code');
    writeRecord(repo, { commit: failed, failed: [{ name: 'v1', script: 'test:v1-live', at: NOW.toISOString(), why: ['the wizard never offered vLLM'] }] });
    const fixed = commit({ 'tests/lib/other.ts': 'export const other = () => 2;\n' }, 'the fix');
    expect(plan(repo, fixed)['test:v1-live']).toEqual({ ran: 'full', because: `v1-live failed on ${failed.slice(0, 12)}, its last run, and a failure is never carried` });

    const fresh = aRepo();
    writeRecord(fresh.repo, { commit: fresh.base });
    const head = fresh.commit({ 'tests/lib/other.ts': 'export const other = () => 2;\n' }, 'tests');
    expect(plan(fresh.repo, head)['test:browser-live']).toEqual({ ran: 'full', because: 'no ancestor of this commit passed browser-live' });
  });

  it('runs a suite in full when its kept proof is of other code than its last pass, or predates naming every file it ran', () => {
    const { repo, commit, base, proof } = aRepo();
    keepProofs(proofStore(repo), [proof({ ran: { 'apps/backend/src/ran.ts': '0'.repeat(40) } })], repo);
    const head = commit({ 'apps/backend/src/never.ts': 'export const never = () => 2;\n' }, 'code');
    expect(plan(repo, head)['test:v1-live']).toEqual({ ran: 'full', because: `apps/backend/src/never.ts changed, and its kept proofs are of other code than ${base.slice(0, 12)}` });

    const older = aRepo();
    const { ran: _ran, ...withoutRan } = older.proof({});
    keepProofs(proofStore(older.repo), [withoutRan], older.repo);
    const changed = older.commit({ 'apps/backend/src/never.ts': 'export const never = () => 2;\n' }, 'code');
    expect(plan(older.repo, changed)['test:v1-live']).toEqual({ ran: 'full', because: 'apps/backend/src/never.ts changed, and its kept proofs predate naming every file a run ran' });
  });

  it('runs a suite whose helpers changed, followed through relative and package imports, and no suite that does not import them', () => {
    const { repo, commit, proof } = aRepo();
    keepProofs(proofStore(repo), [proof({})], repo);
    const helper = commit({ 'tests/lib/v1-helper.ts': 'export const helper = () => 2;\n' }, 'helper');
    expect(plan(repo, helper)).toMatchObject({ 'test:v1-live': { ran: 'full', because: 'tests/lib/v1-helper.ts, which it runs, changed' }, 'test:browser-live': { ran: 'nothing' } });
    const kit = commit({ 'packages/kit/testing/stand.ts': 'export const stand = () => 2;\n' }, 'kit');
    expect(plan(repo, kit)['test:v1-live']).toEqual({ ran: 'full', because: 'packages/kit/testing/stand.ts, which it runs, changed' });
    expect(importsOf(repo, 'tests/v1-live.ts')).toEqual(['packages/kit/testing/stand.ts', 'tests/lib/v1-helper.ts', 'tests/v1-live.ts']);
  });

  it('follows extensionless, directory index and .tsx imports into what a suite runs', () => {
    const { repo, commit } = aRepo();
    commit({
      'tests/lib/dir/index.ts': "export { leaf } from './leaf';\n",
      'tests/lib/dir/leaf.tsx': 'export const leaf = 1;\n',
      'tests/release-live.ts': "import { leaf } from './lib/dir';\nleaf;\n",
    }, 'rehearsal');
    expect(importsOf(repo, 'tests/release-live.ts')).toEqual(['tests/lib/dir/index.ts', 'tests/lib/dir/leaf.tsx', 'tests/release-live.ts']);
  });

  it('finds the test files that reach a helper through the helpers between, and none that do not', () => {
    const { repo, commit } = aRepo();
    commit({
      'tests/lib/runs-script.ts': "export const runs = () => 'scripts/root-node/root-ready.sh';\n",
      'tests/lib/between.ts': "import { runs } from './runs-script.js';\nexport const between = runs;\n",
      'tests/lib/far.test.ts': "import { between } from './between.js';\nbetween();\n",
      'tests/lib/near.test.ts': "import { runs } from './runs-script.js';\nruns();\n",
      'tests/lib/apart.test.ts': "import { other } from './other.js';\nother();\n",
    }, 'helpers');
    expect(importersAmong(repo, ['tests/lib/apart.test.ts', 'tests/lib/far.test.ts', 'tests/lib/near.test.ts'], ['tests/lib/runs-script.ts'])).toEqual(['tests/lib/far.test.ts', 'tests/lib/near.test.ts']);
    expect(importersAmong(repo, ['tests/lib/apart.test.ts'], [])).toEqual([]);
  });

  it('finds the files that name a path among the text files alone, never a binary that happens to hold its bytes', () => {
    const { repo, commit } = aRepo();
    commit({ 'bin/tool': '\u007fELF\u0000\u0000charts/instance\u0000', 'tests/lib/names.ts': "export const chart = 'charts/instance';\n" }, 'a binary and a reader');
    expect(referencingIn(repo)('charts/instance')).toEqual(['tests/lib/names.ts']);
  });

  it('runs a suite for a changed shell script when a helper it imports runs the script or a script that runs it, and leaves the others', () => {
    const { repo, commit, proof } = aRepo();
    keepProofs(proofStore(repo), [proof({})], repo);
    const scripts = commit({
      'scripts/root-node/root-ready.sh': 'echo ready\n',
      'scripts/root-node/update.sh': 'bash "$(dirname "$0")/root-ready.sh"\n',
      'scripts/root-node/packages.sh': 'die "run bootstrap.sh and root-ready.sh again"\n',
      'scripts/root-node/tests/root-ready.bats': 'setup() {\n  under_test "$BATS_TEST_DIRNAME/../root-ready.sh"\n}\n',
      'tests/lib/v1-helper.ts': "import { spawnSync } from 'node:child_process';\nexport const helper = () => spawnSync('bash', ['scripts/root-node/update.sh']);\n",
      'tests/lib/other.ts': "export const other = () => { throw new Error('packages.sh refused'); };\n",
      'tests/browser-live.ts': "import { other } from './lib/other.js';\nother();\n",
      'dependencies.pins.json': '{"files":[{"file":"scripts/root-node/packages.sh"}]}\n',
    }, 'scripts');
    writeRecord(repo, { commit: scripts, checked: GATED_STEPS.map((step) => ({ name: step.name, script: step.script, minutes: 1, at: SHIPPED_AT })) });
    const changed = commit({ 'scripts/root-node/root-ready.sh': 'echo ready now\n' }, 'the script');
    const found = plan(repo, changed);
    expect(found['test:v1-live']).toEqual({ ran: 'full', because: 'scripts/root-node/root-ready.sh, which tests/lib/v1-helper.ts runs, changed' });
    expect(found['test:browser-live']).toEqual({ ran: 'nothing', since: scripts, passedAt: SHIPPED_AT });
    const named = commit({ 'tests/lib/v1-helper.ts': "export const helper = () => { throw new Error('update.sh failed'); };\n" }, 'named only');
    writeRecord(repo, { commit: named, checked: GATED_STEPS.map((step) => ({ name: step.name, script: step.script, minutes: 1, at: SHIPPED_AT })) });
    const again = commit({ 'scripts/root-node/root-ready.sh': 'echo ready again\n' }, 'the script again');
    expect(plan(repo, again)['test:v1-live']).toEqual({ ran: 'nothing', since: named, passedAt: SHIPPED_AT });
  });

  it('names each changed line since a step\'s last pass for the coupler\'s plan', () => {
    const { repo, commit, base } = aRepo();
    const head = commit({ 'apps/backend/src/never.ts': 'export const never = () => 1;\nexport const more = () => 3;\n', 'charts/koala/values.yaml': 'a: 2\n' }, 'code');
    expect(changeBetween(repo, base, head)).toEqual({ whole: [], lines: { 'apps/backend/src/never.ts': [[2, 2]], 'charts/koala/values.yaml': [[1, 1]] }, removedAfter: {} });
  });

  it('lets main take a commit on its own ship record, whatever reached each step, and refuses one with passes but no ship record', () => {
    const { repo, commit, base } = aRepo();
    const head = commit({ 'apps/backend/src/never.ts': 'export const never = () => 2;\n' }, 'code');
    const steps: StepPassed[] = [{ name: 'lint', script: 'lint', minutes: 1 }, { name: 'v1', script: 'test:v1-live', minutes: 0, scope: { ran: 'nothing', since: base, passedAt: SHIPPED_AT } }];
    writeRecord(repo, { commit: head, checked: steps });
    expect(pushRefusal('refs/heads/main', pushedGates(repo, head))).toMatch(/npm run ship/);
    writeRecord(repo, { commit: head, checked: steps, shipped: { at: NOW.toISOString(), steps } });
    expect(pushRefusal('refs/heads/main', pushedGates(repo, head))).toBeUndefined();
  });
});

describe('the live and VM suites a change reaches, wherever they last passed', () => {
  it('are named with why, and with what their kept proof lacks where that is why, and none is for a change no suite runs', () => {
    const { repo, base, proof } = aRepo();
    keepProofs(proofStore(repo), [proof({})], repo);
    const ran = suitesReaching(repo, base, ['apps/backend/src/ran.ts']);
    expect(ran).toContainEqual({ suite: 'v1-live', because: `apps/backend/src/ran.ts, which it ran on ${base.slice(0, 12)}, changed` });
    expect(ran).toContainEqual({ suite: 'mesh-live', because: 'apps/backend/src/ran.ts changed, and it keeps no proof of what it runs', noProof: 'it keeps no proof of what it runs' });
    const never = suitesReaching(repo, base, ['apps/backend/src/never.ts']).map(({ suite }) => suite);
    expect(never).toContain('mesh-live');
    expect(never).not.toContain('v1-live');
    expect(suitesReaching(repo, base, ['tests/lib/v1-helper.ts'])).toEqual([{ suite: 'v1-live', because: 'tests/lib/v1-helper.ts, which it runs, changed' }]);
    expect(suitesReaching(repo, base, ['docs/a.md'])).toEqual([]);
  });
});

describe('what the soak runs on a commit, each VM suite from the nearest commit it passed on', () => {
  it('runs a VM suite with no kept proof in full for a code change, and records one untouched by a test-only change as it passed there', () => {
    const { repo, commit, base } = aRepo();
    const helper = commit({ 'tests/lib/other.ts': 'export const other = () => 2;\n' }, 'a helper no suite imports');
    expect(plan(repo, helper)['test:mesh-live']).toEqual({ ran: 'nothing', since: base, passedAt: SHIPPED_AT });
    const code = commit({ 'apps/backend/src/never.ts': 'export const never = () => 2;\n' }, 'code');
    expect(plan(repo, code)['test:mesh-live']).toEqual({ ran: 'full', because: 'apps/backend/src/never.ts changed, and it keeps no proof of what it runs' });
  });
});
