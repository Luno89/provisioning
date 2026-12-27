import { describe, it, expect, beforeEach } from 'vitest';
import type { NodeRequest } from '@koala/agent-engine/procedure';
import { createReleaseOperations, type BrowserTestsRequest, type ReleaseSignIn, type ReleaseSignInReady, type ReleaseSignInState } from './handlers.js';
import { acting, fakeSlotAdapter, memorySlotCluster, recordedReleases } from '../testing/fake-slots.js';
import type { SlotAdapter } from '../adapter.js';
import type { OdooRelease } from '../../../releases/lib/odoo-release.js';
import type { ReleaseE2E } from '../../../releases/lib/release-e2e.js';
import type { ReleaseRunInput, RollBackRunInput, SignInRunInput } from '../../../releases/lib/release-run.js';

let records: OdooRelease[];
let breakOn: string | undefined;
let signInReady: ReleaseSignInReady;
let signInStates: ReleaseSignInState[];

const { actions, act } = acting(() => breakOn);

const cluster = memorySlotCluster(act, {
  exec: async (_target, pod, command) => {
    if (command[0] === 'koala-sign-in-setup') await act(`sign in ${pod}`);
    return '{}';
  },
});

const adapter = fakeSlotAdapter(act);

const input: ReleaseRunInput = {
  ownerId: 'bo', projectId: 'p1', adapter: 'fake',
  target: { clusterId: 'machine-dev', clusterName: 'dev', namespace: 'shop', release: 'shop' },
  build: { releaseId: 'r2', image: 'reg/shop:two', source: { owner: 'bo', repo: 'shop', commit: 'two' } },
};

const release = (id: string, extra: Partial<OdooRelease> = {}): OdooRelease => ({ id, ownerId: 'bo', projectId: 'p1', pipelineRunId: id, commit: id === 'r1' ? 'one' : 'two', image: `reg/shop:${id === 'r1' ? 'one' : 'two'}`, state: 'preparing',startedAt: id, updatedAt: id, ...extra });

const signIn: ReleaseSignIn = {
  ready: async () => signInReady,
  record: async (_release, signInState) => { signInStates.push(signInState); },
};

let tested: BrowserTestsRequest[];
const ops = (browser = true) => createReleaseOperations({
  cluster,
  signIn,
  adapters: { fake: adapter },
  releases: recordedReleases({ get: () => records, set: (next) => { records = next; } }),
  ...(browser ? { browserTests: async (request: BrowserTestsRequest): Promise<ReleaseE2E> => { tested.push(request); return { state: 'passed', summary: '1 passed', startedAt: 't0', finishedAt: 't1' }; } } : {}),
  now: () => '2026-10-15T00:00:00Z',
});

const request = (inputs: Record<string, unknown> = {}, settings: Record<string, unknown> = {}, runInputs: unknown = input) => ({
  inputs, node: { settings }, run: { inputs: runInputs },
}) as unknown as NodeRequest;

const stateOf = (id: string) => records.find((entry) => entry.id === id);

beforeEach(() => {
  actions.length = 0;
  cluster.seed(input.target, { installed: true, live: 'a', tags: { a: 'one', b: undefined } });
  records = [release('r1', { state: 'live', slot: 'a' }), release('r2', { state: 'queued' })];
  breakOn = undefined;
  tested = [];
  signInReady = { secret: { kind: 'Secret' }, checksum: 'c1', commands: [['koala-sign-in-setup']] };
  signInStates = [];
});

describe('opening a release', () => {
  it('puts the first release into slot a, and every later one beside the live slot', async () => {
    expect(await ops()['releases.open']!(request())).toMatchObject({ exit: 'beside', outputs: { release: input } });
    expect(stateOf('r2')).toMatchObject({ state: 'preparing' });
    cluster.seed(input.target, { installed: false, live: 'a', tags: { a: undefined, b: undefined } });
    expect(await ops()['releases.open']!(request())).toMatchObject({ exit: 'first' });
  });

  it('says when the release is gone', async () => {
    records = [];
    expect(await ops()['releases.open']!(request())).toEqual({ exit: 'gone', outputs: { reason: 'the release is no longer recorded' } });
  });
});

describe('installing the first release', () => {
  it('installs a fresh app into slot a', async () => {
    expect(await ops()['releases.install-first']!(request({ release: input }))).toMatchObject({ exit: 'done', outputs: { release: { slot: 'a' } } });
    expect(actions).toEqual(['put Secret', 'apply two live=a a=- b=- sign-in=c1', 'wait data', 'init a', 'apply two live=a a=two b=- sign-in=c1', 'wait app-a', 'sign in app-a']);
  });

  it('applies the build\'s chart as the app\'s adapter gives it back, every time', async () => {
    cluster.charts.length = 0;
    await ops()['releases.install-first']!(request({ release: input }));
    expect(cluster.charts).toEqual([['deploy/chart/templates/named-by-the-adapter.yaml'], ['deploy/chart/templates/named-by-the-adapter.yaml']]);
  });

  it('restores a client\'s database instead, brings the repository\'s modules in, then lets the upload go', async () => {
    const restoring: SlotAdapter = { ...adapter, restore: async (_c, _t, slot, _b, mode) => { await act(`restore ${slot} ${mode}`); } };
    const withRestore = createReleaseOperations({ cluster, signIn, adapters: { fake: restoring }, releases: { list: async () => records, save: async () => undefined }, now: () => 'now' });
    const restored = { ...input, build: { ...input.build, restore: { mode: 'copy' as const } } };
    expect(await withRestore['releases.install-first']!(request({ release: restored }))).toMatchObject({ exit: 'done' });
    expect(actions).toEqual(['put Secret', 'apply two live=a a=- b=- sign-in=c1', 'wait data', 'restore a copy', 'upgrade a', 'apply two live=a a=two b=- sign-in=c1', 'wait app-a', 'sign in app-a', 'remove pvc shop-import']);
    expect(await ops()['releases.install-first']!(request({ release: restored }))).toEqual({ exit: 'failed', outputs: { reason: 'Fake cannot start from a client\'s database' } });
  });
});

describe('preparing beside the live slot', () => {
  it('clears the idle slot, copies the live data in, quiets and upgrades it, then starts it on the preview address', async () => {
    expect(await ops()['releases.prepare']!(request({ release: input }))).toMatchObject({ exit: 'ready', outputs: { release: { slot: 'b' } } });
    expect(actions).toEqual(['put Secret', 'apply two live=a a=one b=- sign-in=c1', 'copy a->b', 'quiet b', 'upgrade b', 'apply two live=a a=one b=two preview sign-in=c1', 'wait app-b', 'sign in app-b']);
    expect(stateOf('r2')).toMatchObject({ state: 'preparing', slot: 'b' });
  });

  it('fails with the reason and leaves the live slot alone', async () => {
    breakOn = 'upgrade';
    expect(await ops()['releases.prepare']!(request({ release: input }))).toEqual({ exit: 'failed', outputs: { reason: 'upgrade b broke' } });
    expect(actions.some((action) => action.startsWith('scale'))).toBe(false);
  });
});

describe('the preview\'s browser tests', () => {
  it('keeps what the tests found on the release, as running and then as they ended', async () => {
    const result = await ops()['releases.browser-tests']!(request({ release: { ...input, slot: 'b' } }));
    expect(result).toEqual({ exit: 'done', outputs: { report: { state: 'passed', summary: '1 passed', startedAt: 't0', finishedAt: 't1' } } });
    expect(tested).toEqual([{ target: input.target, source: input.build.source, ownerId: 'bo', releaseId: 'r2', slot: 'b', image: 'reg/shop:two' }]);
    expect(stateOf('r2')).toMatchObject({ state: 'preview', e2e: { state: 'passed' } });
  });

  it('reads the tests at the commit the release names for them, when a push changed only its tests', async () => {
    records = records.map((entry) => (entry.id === 'r2' ? { ...entry, testsFrom: 'three' } : entry));
    await ops()['releases.browser-tests']!(request({ release: { ...input, slot: 'b' } }));
    expect(tested.map((run) => run.source)).toEqual([{ owner: 'bo', repo: 'shop', commit: 'three' }]);
    expect(tested.map((run) => run.image)).toEqual(['reg/shop:two']);
  });

  it('records that they could not run on a worker without them, and goes on', async () => {
    expect(await ops(false)['releases.browser-tests']!(request({ release: { ...input, slot: 'b' } }))).toMatchObject({ exit: 'done' });
    expect(stateOf('r2')).toMatchObject({ state: 'preview', e2e: { state: 'unavailable', reason: 'browser tests are not set up on this worker' } });
  });
});

describe('cutting over', () => {
  it('puts the live slot in maintenance, copies and upgrades again, switches live and stops the old slot', async () => {
    cluster.seed(input.target, { installed: true, live: 'a', tags: { a: 'one', b: 'two' } });
    expect(await ops()['releases.switch']!(request({ release: { ...input, slot: 'b' } }))).toMatchObject({ exit: 'done' });
    expect(actions).toEqual(['put Secret', 'scale app-a 0', 'apply two live=a a=one b=- sign-in=c1', 'copy a->b', 'upgrade b', 'apply two live=b a=one b=two sign-in=c1', 'scale app-a 0', 'wait app-b', 'sign in app-b']);
  });

  it('starts the old slot again when the cut-over breaks before live switched', async () => {
    breakOn = 'upgrade';
    expect(await ops()['releases.switch']!(request({ release: { ...input, slot: 'b' } }))).toEqual({ exit: 'failed', outputs: { reason: 'upgrade b broke. The slot that was live serves again' } });
    expect(actions.at(-1)).toBe('scale app-a 1');
  });
});

describe('marking a release', () => {
  it('records live and sets the one it replaced aside as the way back', async () => {
    await ops()['releases.mark']!(request({ release: { ...input, slot: 'b' } }, { state: 'live' }));
    expect(stateOf('r2')).toMatchObject({ state: 'live', slot: 'b', liveAt: '2026-10-15T00:00:00Z' });
    expect(stateOf('r1')).toMatchObject({ state: 'superseded', replacedBy: 'r2', reason: 'replaced by the release of two' });
  });

  it('records a failure with its reason, and refuses a state it does not mark', async () => {
    await ops()['releases.mark']!(request({ release: input, reason: 'it broke' }, { state: 'failed' }));
    expect(stateOf('r2')).toMatchObject({ state: 'failed', reason: 'it broke' });
    await expect(ops()['releases.mark']!(request({ release: input }, { state: 'rolling-back' }))).rejects.toThrow('cannot mark a release rolling-back');
  });
});

describe('a stopped release', () => {
  it('clears a waiting preview and sets it aside for the newer build', async () => {
    records = [release('r1', { state: 'live', slot: 'a' }), release('r2', { state: 'preview', slot: 'b' })];
    cluster.seed(input.target, { installed: true, live: 'a', tags: { a: 'one', b: 'two' } });
    await ops()['releases.stopped']!(request());
    expect(actions).toEqual(['put Secret', 'apply two live=a a=one b=- sign-in=c1']);
    expect(stateOf('r2')).toMatchObject({ state: 'superseded', reason: 'a newer build took its place' });
  });

  it('marks one stopped mid cut-over failed and starts the live slot again, and leaves a settled one alone', async () => {
    records = [release('r1', { state: 'live', slot: 'a' }), release('r2', { state: 'cutting-over', slot: 'b' })];
    await ops()['releases.stopped']!(request());
    expect(actions).toEqual(['scale app-a 1']);
    expect(stateOf('r2')).toMatchObject({ state: 'failed' });
    actions.length = 0;
    await ops()['releases.stopped']!(request());
    expect(actions).toEqual([]);
  });
});

describe('rolling back', () => {
  const back: RollBackRunInput = { ...input, from: 'r2', to: { releaseId: 'r1', image: 'reg/shop:one', source: { owner: 'bo', repo: 'shop', commit: 'one' } } };

  it('starts the kept slot, makes it live, and records the earlier release live again and the later one rolled back', async () => {
    records = [release('r1', { state: 'superseded', slot: 'a', replacedBy: 'r2', reason: 'replaced' }), release('r2', { state: 'live', slot: 'b' })];
    cluster.seed(input.target, { installed: true, live: 'b', tags: { a: 'one', b: 'two' } });
    expect(await ops()['releases.roll-back']!(request({}, {}, back))).toEqual({ exit: 'done', outputs: {} });
    expect(actions).toEqual(['put Secret', 'scale app-a 1', 'wait app-a', 'apply one live=a a=one b=- sign-in=c1', 'wait app-a', 'sign in app-a']);
    expect(stateOf('r1')).toMatchObject({ state: 'live', slot: 'a', restoredAt: '2026-10-15T00:00:00Z' });
    expect(stateOf('r1')).not.toHaveProperty('replacedBy');
    expect(stateOf('r2')).toMatchObject({ state: 'rolled-back', reason: 'rolled back to the release of one' });
  });

  it('stops the kept slot again when it never comes up, and keeps the current one live', async () => {
    records = [release('r1', { state: 'superseded', slot: 'a' }), release('r2', { state: 'live', slot: 'b' })];
    cluster.seed(input.target, { installed: true, live: 'b', tags: { a: 'one', b: 'two' } });
    breakOn = 'wait app-a';
    expect(await ops()['releases.roll-back']!(request({}, {}, back))).toEqual({ exit: 'failed', outputs: { reason: 'wait app-a broke' } });
    expect(actions).toEqual(['put Secret', 'scale app-a 1', 'wait app-a', 'scale app-a 0']);
    expect(stateOf('r2')).toMatchObject({ state: 'live', reason: 'the rollback failed: wait app-a broke' });
  });

  it('refuses when the kept slot no longer holds that release, and keeps the current one live', async () => {
    records = [release('r1', { state: 'superseded', slot: 'a' }), release('r2', { state: 'live', slot: 'b' })];
    cluster.seed(input.target, { installed: true, live: 'b', tags: { a: 'three', b: 'two' } });
    expect(await ops()['releases.roll-back']!(request({}, {}, back))).toEqual({ exit: 'failed', outputs: { reason: 'slot a no longer holds the release of one' } });
    expect(stateOf('r2')).toMatchObject({ state: 'live', reason: 'the rollback failed: slot a no longer holds the release of one' });
  });
});

describe('signing the person in to the slot a release brings up', () => {
  it('writes the sign-in Secret before the chart, stamps the chart with it, and sets sign-in up in slot a once it serves', async () => {
    expect(await ops()['releases.install-first']!(request({ release: input }))).toMatchObject({ exit: 'done' });
    expect(actions).toEqual(['put Secret', 'apply two live=a a=- b=- sign-in=c1', 'wait data', 'init a', 'apply two live=a a=two b=- sign-in=c1', 'wait app-a', 'sign in app-a']);
    expect(signInStates).toEqual([{ status: 'applied' }]);
  });

  it('sets sign-in up in the preview slot, whose database is its own', async () => {
    expect(await ops()['releases.prepare']!(request({ release: input }))).toMatchObject({ exit: 'ready' });
    expect(actions.slice(-2)).toEqual(['wait app-b', 'sign in app-b']);
    expect(actions[0]).toBe('put Secret');
  });

  it('sets sign-in up in the slot that went live after a cut-over, and in the kept slot after a roll back', async () => {
    cluster.seed(input.target, { installed: true, live: 'a', tags: { a: 'one', b: 'two' } });
    expect(await ops()['releases.switch']!(request({ release: input }))).toMatchObject({ exit: 'done' });
    expect(actions.slice(-2)).toEqual(['wait app-b', 'sign in app-b']);
    actions.length = 0;
    cluster.seed(input.target, { installed: true, live: 'b', tags: { a: 'one', b: 'two' } });
    records = [release('r1', { state: 'rolled-back', slot: 'a' }), release('r2', { state: 'live', slot: 'b' })];
    const back: RollBackRunInput = { ownerId: 'bo', projectId: 'p1', adapter: 'fake', target: input.target, from: 'r2', to: { releaseId: 'r1', image: 'reg/shop:one', source: { owner: 'bo', repo: 'shop', commit: 'one' } } };
    expect(await ops()['releases.roll-back']!(request({}, {}, back))).toMatchObject({ exit: 'done' });
    expect(actions.slice(-2)).toEqual(['wait app-a', 'sign in app-a']);
  });

  it('releases a project with no address yet without sign-in, and the person is told it waits for one', async () => {
    signInReady = { waiting: 'sign-in is set up once the project has an address' };
    expect(await ops()['releases.install-first']!(request({ release: input }))).toMatchObject({ exit: 'done' });
    expect(actions).toEqual(['apply two live=a a=- b=- sign-in=-', 'wait data', 'init a', 'apply two live=a a=two b=- sign-in=-', 'wait app-a']);
    expect(signInStates).toEqual([{ status: 'waiting', why: 'sign-in is set up once the project has an address' }]);
  });

  it('fails the step with why when sign-in cannot be set up, and records it failed', async () => {
    breakOn = 'sign in';
    expect(await ops()['releases.install-first']!(request({ release: input }))).toEqual({ exit: 'failed', outputs: { reason: 'signing in to slot a could not be set up: sign in app-a broke' } });
    expect(signInStates).toEqual([{ status: 'failed', error: 'sign in app-a broke' }]);
  });
});

describe('clearing a preview', () => {
  it('waits for the live slot the chart rolled, and sets the current sign-in up in it again', async () => {
    cluster.seed(input.target, { installed: true, live: 'a', tags: { a: 'one', b: 'two' } });
    expect(await ops()['releases.clear']!(request({ release: input }))).toEqual({ exit: 'done', outputs: {} });
    expect(actions).toEqual(['put Secret', 'apply two live=a a=one b=- sign-in=c1', 'wait app-a', 'sign in app-a']);
  });
});

describe('signing the person in again when the project\'s address changes', () => {
  const again: SignInRunInput = { ownerId: 'bo', projectId: 'p1', adapter: 'fake', target: input.target, live: { releaseId: 'r1', image: 'reg/shop:one', source: { owner: 'bo', repo: 'shop', commit: 'one' } } };

  it('writes the new sign-in, rolls the live slot onto it, and sets sign-in up there once it serves', async () => {
    expect(await ops()['releases.sign-in']!(request({}, {}, again))).toEqual({ exit: 'done', outputs: {} });
    expect(actions).toEqual(['put Secret', 'apply one live=a a=one b=- sign-in=c1', 'wait app-a', 'sign in app-a']);
    expect(signInStates).toEqual([{ status: 'applied' }]);
  });

  it('says it waits when the project has no address any more, and leaves the live slot without sign-in', async () => {
    signInReady = { waiting: 'sign-in is set up once the project has an address' };
    expect(await ops()['releases.sign-in']!(request({}, {}, again))).toEqual({ exit: 'done', outputs: {} });
    expect(actions).toEqual(['apply one live=a a=one b=- sign-in=-', 'wait app-a']);
    expect(signInStates).toEqual([{ status: 'waiting', why: 'sign-in is set up once the project has an address' }]);
  });

  it('fails with why when the live slot no longer runs the release it was started for', async () => {
    cluster.seed(input.target, { installed: true, live: 'a', tags: { a: 'three', b: undefined } });
    expect(await ops()['releases.sign-in']!(request({}, {}, again))).toEqual({ exit: 'failed', outputs: { reason: 'slot a no longer runs the release of one, so sign-in was not set up' } });
    expect(actions).toEqual([]);
  });

  it('fails with why, and records it failed, when the setup in the slot breaks', async () => {
    breakOn = 'sign in';
    expect(await ops()['releases.sign-in']!(request({}, {}, again))).toEqual({ exit: 'failed', outputs: { reason: 'signing in to slot a could not be set up: sign in app-a broke' } });
    expect(signInStates).toEqual([{ status: 'failed', error: 'sign in app-a broke' }]);
  });
});
