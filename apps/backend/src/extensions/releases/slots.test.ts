import { describe, expect, it } from 'vitest';
import type { Procedure, QuestionRequest } from '@koala/agent-engine/procedure';
import type { OdooRelease, SlotState } from '../../releases/lib/odoo-release.js';
import { CUT_OVER, CUT_OVER_LOSING, DISCARD, RETEST, type ReleaseRunInput, type RollBackRunInput, type SignInRunInput } from '../../releases/lib/release-run.js';
import type { SchemaSnapshot } from '../../releases/lib/release-compare.js';
import { SNAPSHOT_SQL } from './postgres-compare.js';
import { askingNodes, runOnHost } from '../testing/host-op-runs.js';
import { createReleaseOperations } from './operations/handlers.js';
import { REPLACE, SLOTS, SLOTS_ROLL_BACK, SLOTS_SIGN_IN } from './procedures.js';
import { acting, fakeSlotAdapter, memorySlotCluster, recordedReleases } from './testing/fake-slots.js';

const INPUT: ReleaseRunInput = {
  ownerId: 'bo', projectId: 'p1', adapter: 'fake',
  target: { clusterId: 'machine-dev', clusterName: 'dev', provider: 'machine', namespace: 'shop', release: 'shop' },
  host: 'shop.apps.local', previewHost: 'shop-preview.apps.local',
  build: { releaseId: 'r2', image: 'reg/shop:two', source: { owner: 'bo', repo: 'shop', commit: 'two' } },
};

const record = (id: string, extra: Partial<OdooRelease> = {}): OdooRelease => ({ id, ownerId: 'bo', projectId: 'p1', pipelineRunId: id, commit: id === 'r1' ? 'one' : 'two', image: `reg/shop:${id === 'r1' ? 'one' : 'two'}`, state: 'preparing', host: 'h', startedAt: id, updatedAt: id, ...extra });

interface Compared {
  live: SchemaSnapshot;
  prepared: SchemaSnapshot;
  counts: Record<string, number>[];
}

function world(over: { state: SlotState; records: OdooRelease[]; answers?: string[]; breakOn?: string; deploy?: { ok: true } | { ok: false; reason: string }; compared?: Compared }) {
  const compared = over.compared ?? { live: {}, prepared: {}, counts: [] };
  const counted = [...compared.counts];
  let records = over.records;
  const asked: QuestionRequest[] = [];
  const answers = [...(over.answers ?? [])];
  const { actions, act } = acting(() => over.breakOn);
  const cluster = memorySlotCluster(act, {
    exec: async (_target, _pod, command) => {
      const sql = command.at(-1)!;
      const database = command[command.indexOf('-d') + 1];
      const { live } = await cluster.state(INPUT.target);
      if (sql === SNAPSHOT_SQL) return JSON.stringify(database === `db_${live}` ? compared.live : compared.prepared);
      return JSON.stringify(counted.length > 1 ? counted.shift() : counted[0] ?? {});
    },
    put: async () => undefined,
  });
  cluster.seed(INPUT.target, over.state);
  const adapter = fakeSlotAdapter(act);
  const operations = createReleaseOperations({
    cluster,
    signIn: { ready: async () => ({ waiting: 'this project has no address in this test' }), record: async () => undefined },
    adapters: { fake: adapter },
    releases: recordedReleases({ get: () => records, set: (next) => { records = next; } }),
    browserTests: async () => { actions.push('tests'); return { state: 'passed', summary: '1 passed', startedAt: 't0', finishedAt: 't1' }; },
    images: {
      deploy: async (projectId, pipelineRunId) => { actions.push(`deploy ${projectId} ${pipelineRunId}`); return { workflowId: 'app-deploy-1' }; },
      settled: async (workflowId) => { actions.push(`settled ${workflowId}`); return over.deploy ?? { ok: true }; },
    },
    now: () => '2026-10-15T00:00:00Z',
  });
  const nodes = askingNodes(async (request) => {
    asked.push(request);
    const answer = answers.shift();
    return answer ? { answered: true, value: answer } : { answered: false, reason: 'the run was stopped' };
  });
  const run = (procedure: Procedure, inputs: ReleaseRunInput | RollBackRunInput | SignInRunInput | Record<string, unknown>) =>
    runOnHost({ procedure, operations, nodes, runId: 'release-p1~1', agentId: 'release', ownerId: 'bo', inputs });
  return { run, actions, asked, records: () => records, state: () => cluster.state(INPUT.target) };
}

const stateOf = (records: OdooRelease[], id: string) => records.find((entry) => entry.id === id);

describe('releasing beside the live slot', () => {
  it('puts the first release into slot a and makes it live', async () => {
    const w = world({ state: { installed: false, live: 'a', tags: { a: undefined, b: undefined } }, records: [record('r2')] });
    expect(await w.run(SLOTS, INPUT)).toMatchObject({ outcome: 'ok', reason: 'the first release is live in slot a' });
    expect(w.actions).toEqual(['apply two live=a a=- b=- sign-in=-', 'wait data', 'init a', 'apply two live=a a=two b=- sign-in=-', 'wait app-a']);
    expect(stateOf(w.records(), 'r2')).toMatchObject({ state: 'live', slot: 'a' });
  });

  it('prepares a later build beside the live one, tests it, asks the person, runs the tests again when asked, then cuts over', async () => {
    const w = world({ state: { installed: true, live: 'a', tags: { a: 'one', b: undefined } }, records: [record('r1', { state: 'live', slot: 'a' }), record('r2', { state: 'queued' })], answers: [RETEST, CUT_OVER] });
    expect(await w.run(SLOTS, INPUT)).toMatchObject({ outcome: 'ok', reason: 'the release is live' });
    expect(w.actions).toEqual([
      'apply two live=a a=one b=- sign-in=-', 'copy a->b', 'quiet b', 'upgrade b', 'apply two live=a a=one b=two preview sign-in=-', 'wait app-b',
      'tests', 'tests',
      'scale app-a 0', 'apply two live=a a=one b=- sign-in=-', 'copy a->b', 'upgrade b', 'apply two live=b a=one b=two sign-in=-', 'scale app-a 0', 'wait app-b',
    ]);
    expect(w.asked.map((question) => question.choices)).toEqual([[CUT_OVER, DISCARD, RETEST], [CUT_OVER, DISCARD, RETEST]]);
    expect(stateOf(w.records(), 'r2')).toMatchObject({ state: 'live', slot: 'b', e2e: { state: 'passed' } });
    expect(stateOf(w.records(), 'r1')).toMatchObject({ state: 'superseded', replacedBy: 'r2' });
    expect(await w.state()).toEqual({ installed: true, live: 'b', tags: { a: 'one', b: 'two' } });
  });

  it('asks the person to confirm what a release would lose, records it, and cuts over only on that answer', async () => {
    const w = world({
      state: { installed: true, live: 'a', tags: { a: 'one', b: undefined } }, records: [record('r1', { state: 'live', slot: 'a' }), record('r2')], answers: [CUT_OVER_LOSING],
      compared: { live: { shop_order: { id: 'integer', note: 'text' } }, prepared: { shop_order: { id: 'integer' } }, counts: [{ 'columns|shop_order.note': 3 }] },
    });
    expect(await w.run(SLOTS, INPUT)).toMatchObject({ outcome: 'ok', reason: 'the release is live' });
    expect(w.asked.map((question) => question.choices)).toEqual([[CUT_OVER_LOSING, DISCARD, RETEST]]);
    expect(stateOf(w.records(), 'r2')).toMatchObject({ state: 'live', changes: { losing: true, columns: [{ table: 'shop_order', column: 'note', filled: 3 }] } });
  });

  it('stops the cut-over and serves the live slot again when the final copy would lose what the preview did not show', async () => {
    const w = world({
      state: { installed: true, live: 'a', tags: { a: 'one', b: undefined } }, records: [record('r1', { state: 'live', slot: 'a' }), record('r2')], answers: [CUT_OVER],
      compared: { live: { shop_order: { id: 'integer', note: 'text' } }, prepared: { shop_order: { id: 'integer' } }, counts: [{ 'columns|shop_order.note': 0 }, { 'columns|shop_order.note': 2 }] },
    });
    expect(await w.run(SLOTS, INPUT)).toMatchObject({ outcome: 'failed' });
    expect(w.asked.map((question) => question.choices)).toEqual([[CUT_OVER, DISCARD, RETEST]]);
    expect(w.actions.slice(-1)).toEqual(['scale app-a 1']);
    expect(stateOf(w.records(), 'r2')?.reason).toContain('the column shop_order.note is dropped; 2 rows held a value in it');
    expect(stateOf(w.records(), 'r2')?.reason).toContain('The slot that was live serves again');
    expect(stateOf(w.records(), 'r2')).toMatchObject({ state: 'failed', changes: { losing: false } });
    expect((await w.state()).live).toBe('a');
  });

  it('says the live slot is still in maintenance when a stopped cut-over could not put it back', async () => {
    const w = world({
      state: { installed: true, live: 'a', tags: { a: 'one', b: undefined } }, records: [record('r1', { state: 'live', slot: 'a' }), record('r2')], answers: [CUT_OVER], breakOn: 'scale app-a 1',
      compared: { live: { shop_order: { id: 'integer', note: 'text' } }, prepared: { shop_order: { id: 'integer' } }, counts: [{ 'columns|shop_order.note': 0 }, { 'columns|shop_order.note': 2 }] },
    });
    expect(await w.run(SLOTS, INPUT)).toMatchObject({ outcome: 'failed' });
    expect(stateOf(w.records(), 'r2')?.reason).toContain('The slot that was live could not be put back and is still in maintenance: scale app-a 1 broke');
    expect(stateOf(w.records(), 'r2')?.reason).not.toContain('serves again');
  });

  it('clears the preview when the person discards it, leaving the live slot as it was', async () => {
    const w = world({ state: { installed: true, live: 'a', tags: { a: 'one', b: undefined } }, records: [record('r1', { state: 'live', slot: 'a' }), record('r2')], answers: [DISCARD] });
    expect(await w.run(SLOTS, INPUT)).toMatchObject({ outcome: 'ok', reason: 'the person discarded the preview' });
    expect(w.actions.slice(-2)).toEqual(['apply two live=a a=one b=- sign-in=-', 'wait app-a']);
    expect(stateOf(w.records(), 'r2')).toMatchObject({ state: 'discarded' });
    expect(stateOf(w.records(), 'r1')).toMatchObject({ state: 'live' });
  });

  it('fails the release with why when it cannot be prepared, and never touches the live slot', async () => {
    const w = world({ state: { installed: true, live: 'a', tags: { a: 'one', b: undefined } }, records: [record('r1', { state: 'live', slot: 'a' }), record('r2')], breakOn: 'upgrade' });
    expect(await w.run(SLOTS, INPUT)).toMatchObject({ outcome: 'failed', reason: 'upgrade b broke' });
    expect(stateOf(w.records(), 'r2')).toMatchObject({ state: 'failed', reason: 'upgrade b broke' });
    expect(w.actions.some((action) => action.includes('app-a'))).toBe(false);
  });

  it('sets a waiting preview aside when the run is stopped instead of answered', async () => {
    const w = world({ state: { installed: true, live: 'a', tags: { a: 'one', b: undefined } }, records: [record('r1', { state: 'live', slot: 'a' }), record('r2')], answers: [] });
    expect(await w.run(SLOTS, INPUT)).toMatchObject({ outcome: 'failed', reason: 'the run was stopped' });
    expect(stateOf(w.records(), 'r2')).toMatchObject({ state: 'superseded', reason: 'a newer build took its place' });
    expect((await w.state()).tags.b).toBeUndefined();
  });
});

describe('rolling back', () => {
  it('starts the kept slot and makes the earlier release live again', async () => {
    const w = world({ state: { installed: true, live: 'b', tags: { a: 'one', b: 'two' } }, records: [record('r1', { state: 'superseded', slot: 'a', replacedBy: 'r2' }), record('r2', { state: 'live', slot: 'b' })] });
    const back: RollBackRunInput = { ...INPUT, from: 'r2', to: { releaseId: 'r1', image: 'reg/shop:one', source: { owner: 'bo', repo: 'shop', commit: 'one' } } };
    expect(await w.run(SLOTS_ROLL_BACK, back)).toMatchObject({ outcome: 'ok', reason: 'the kept release is live again' });
    expect(stateOf(w.records(), 'r1')).toMatchObject({ state: 'live', slot: 'a' });
    expect(stateOf(w.records(), 'r2')).toMatchObject({ state: 'rolled-back' });
    expect(await w.state()).toEqual({ installed: true, live: 'a', tags: { a: 'one', b: undefined } });
  });
});

describe('signing the person in again', () => {
  it('rolls the live slot onto the project\'s new sign-in and ends when it is set up there', async () => {
    const w = world({ state: { installed: true, live: 'a', tags: { a: 'one', b: undefined } }, records: [record('r1', { state: 'live', slot: 'a' })] });
    const again: SignInRunInput = { ...INPUT, live: { releaseId: 'r1', image: 'reg/shop:one', source: { owner: 'bo', repo: 'shop', commit: 'one' } } };
    expect(await w.run(SLOTS_SIGN_IN, again)).toMatchObject({ outcome: 'ok', reason: 'sign-in follows the project\'s address' });
    expect(await w.state()).toEqual({ installed: true, live: 'a', tags: { a: 'one', b: undefined } });
  });
});

describe('releasing by replacing the running app', () => {
  it('deploys the build\'s image and ends when the app answers', async () => {
    const w = world({ state: { installed: false, live: 'a', tags: { a: undefined, b: undefined } }, records: [] });
    expect(await w.run(REPLACE, { ownerId: 'bo', projectId: 'p1', pipelineRunId: 'b2' })).toMatchObject({ outcome: 'ok', reason: 'the build is deployed' });
    expect(w.actions).toEqual(['deploy p1 b2', 'settled app-deploy-1']);
  });

  it('fails with why when the app never comes up', async () => {
    const w = world({ state: { installed: false, live: 'a', tags: { a: undefined, b: undefined } }, records: [], deploy: { ok: false, reason: 'ImagePullBackOff: reg/api:def not found' } });
    expect(await w.run(REPLACE, { ownerId: 'bo', projectId: 'p1', pipelineRunId: 'b2' })).toMatchObject({ outcome: 'failed', reason: 'ImagePullBackOff: reg/api:def not found' });
  });
});
