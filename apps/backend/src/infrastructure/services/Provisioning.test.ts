import { describe, expect, it, vi } from 'vitest';
import { reopening, type Reopening } from '@koala/engine-core/reopening';
import { mock } from 'vitest-mock-extended';
import type { ProvisioningView, ProvisionReport, ProvisionTarget } from '@koala/engine-core/koala-install';
import { MemoryInfrastructureStore } from '../testing/memory-store.js';
import { openedRecord, pieceHeard, provisionWorkflowId, runEnded, setUpProgress, type ProvisioningRecord, type ProvisionRunInput } from '../lib/provisioning.js';
import type { SetupShare } from '../lib/setup-share.js';
import { ProvisionAsks, Provisioning, type ProvisionRoot, type ProvisionRuns } from './Provisioning.js';
import { DependencyStates } from '../../platform/services/DependencyStates.js';

const KOALA: ProvisionTarget = { kind: 'koala', clusterId: 'machine-desk' };
const LAB: ProvisionTarget = { kind: 'machine', clusterId: 'machine-lab', machine: 'lab', deviceId: 'device-lab' };

function setUp(given: { store?: MemoryInfrastructureStore; revision?: number; tellAgain?: Reopening; startAgain?: Reopening; share?: () => Promise<SetupShare>; liftFails?: number; ready?: (signal: AbortSignal) => Promise<void> } = {}) {
  const store = given.store ?? new MemoryInfrastructureStore();
  const cpu: string[] = [];
  const lifted: { done: () => void }[] = [];
  let gaveBack = false;
  const liftedOnce = () => (gaveBack ? Promise.resolve() : new Promise<void>((done) => { lifted.push({ done }); }));
  const started: ProvisionRunInput[] = [];
  const endings = new Map<string, (why: string) => void>();
  const runs = mock<ProvisionRuns>();
  runs.start.mockImplementation(async (input) => { cpu.push('start'); started.push(input); return provisionWorkflowId(input.target.clusterId); });
  const followsEnded: string[] = [];
  runs.ended.mockImplementation((workflowId, signal) => new Promise<string>((resolve, reject) => {
    endings.set(workflowId, resolve);
    signal?.addEventListener('abort', () => { followsEnded.push(workflowId); reject(signal.reason as Error); }, { once: true });
  }));
  const told: { ownerId: string; view: ProvisioningView }[] = [];
  const toldWaits: { until: (view: ProvisioningView) => boolean; done: () => void }[] = [];
  const toldWhen = (until: (view: ProvisioningView) => boolean) => (told.some((entry) => until(entry.view))
    ? Promise.resolve()
    : new Promise<void>((done) => { toldWaits.push({ until, done }); }));
  const reported: ProvisionReport[] = [];
  const root = mock<ProvisionRoot>();
  const hearing: { count: number; done: () => void }[] = [];
  root.setup.mockImplementation(async (report) => {
    reported.push(report);
    for (const wait of hearing.filter((entry) => reported.length >= entry.count)) { hearing.splice(hearing.indexOf(wait), 1); wait.done(); }
    return { ok: true };
  });
  const rootHeard = (count: number) => (reported.length >= count ? Promise.resolve() : new Promise<void>((done) => { hearing.push({ count, done }); }));
  const logged: string[] = [];
  let clock = Date.parse('2026-11-18T10:00:00.000Z');
  const dependencies = new DependencyStates({ process: 'backend', described: ['mongo', 'temporal'], log: () => undefined });
  const provisioning = new Provisioning({
    store,
    runs,
    dependencies,
    root,
    koala: { ownerId: 'owner-1', clusterId: KOALA.clusterId, revision: given.revision ?? 4 },
    changed: (ownerId, view) => {
      told.push({ ownerId, view });
      for (const wait of toldWaits.filter((entry) => entry.until(view))) { toldWaits.splice(toldWaits.indexOf(wait), 1); wait.done(); }
    },
    log: (line) => { logged.push(line); },
    cpu: {
      cap: async () => { cpu.push('cap'); return given.share ? given.share() : { capped: false, why: 'nothing of yours runs on this machine, so setup uses all of it' }; },
      lift: async () => {
        cpu.push('lift');
        if (cpu.filter((step) => step === 'lift').length <= (given.liftFails ?? 0)) throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6443'), { code: 'ECONNREFUSED' });
        gaveBack = true;
        for (const wait of lifted.splice(0)) wait.done();
      },
    },
    now: () => new Date(clock += 1000),
    liftAgain: reopening(1),
    ...(given.tellAgain ? { tellAgain: given.tellAgain } : {}),
    ...(given.startAgain ? { startAgain: given.startAgain } : {}),
    ...(given.ready ? { ready: given.ready } : {}),
  });
  const end = (workflowId: string, why: string) => {
    const ending = endings.get(workflowId);
    if (!ending) throw new Error(`nothing follows ${workflowId}`);
    ending(why);
  };
  const followed = (workflowId: string) => endings.has(workflowId);
  return { store, runs, started, told, toldWhen, reported, rootHeard, root, logged, provisioning, end, followed, cpu, liftedOnce, followsEnded, dependencies };
}

const earlier = (target: ProvisionTarget, revision: number, stamp: string, over: Partial<ProvisioningRecord> = {}): ProvisioningRecord => ({
  ...openedRecord({ ownerId: 'owner-1', target, revision, reason: 'revision', runId: `provision-${target.clusterId}~${stamp}`, at: `2026-11-17T09:00:0${stamp.length}.000Z` }),
  ...over,
});

const upPieces = (record: ProvisioningRecord) => record.pieces.map((piece) => ({ ...piece, state: 'up' as const }));

describe('the share of the machine a Koala\'s setup gets', () => {
  it('is set before the setup starts, and the person sees it on the setup', async () => {
    const share: SetupShare = { capped: true, cores: 1.5, why: 'setup uses the 1.5 cores that sat free over the last hour, so your apps keep the rest' };
    const { provisioning, store, cpu } = setUp({ share: async () => share });
    await provisioning.start();
    const [record] = await store.getProvisioning(KOALA.clusterId);
    expect(cpu).toEqual(['cap', 'start']);
    expect(record).toMatchObject({ state: 'running', share });
    await provisioning.close();
  });

  it('goes back to the whole machine once the setup ends', async () => {
    const { provisioning, store, end, cpu, liftedOnce } = setUp({ share: async () => ({ capped: true, cores: 1, why: 'setup uses the 1 cores that sat free over the last hour, so your apps keep the rest' }) });
    await provisioning.start();
    const [record] = await store.getProvisioning(KOALA.clusterId);
    await store.patchProvisioning(record!.id, { pieces: upPieces(record!) });
    end(record!.workflowId!, 'Koala is set up');
    await liftedOnce();
    expect(cpu).toEqual(['cap', 'start', 'lift']);
    await provisioning.close();
  });

  it('goes back to the whole machine even when the cluster could not be reached the first time', async () => {
    const { provisioning, store, end, cpu, liftedOnce } = setUp({ liftFails: 1, share: async () => ({ capped: true, cores: 1, why: 'setup uses the 1 cores that sat free over the last hour, so your apps keep the rest' }) });
    await provisioning.start();
    const [record] = await store.getProvisioning(KOALA.clusterId);
    end(record!.workflowId!, 'Koala is set up');
    await liftedOnce();
    expect(cpu).toEqual(['cap', 'start', 'lift', 'lift']);
    await provisioning.close();
  });

  it('that could not be set is said on the setup, which goes on with the whole machine', async () => {
    const { provisioning, store, started } = setUp({ share: async () => { throw new Error('Prometheus answered 503'); } });
    await provisioning.start();
    const [record] = await store.getProvisioning(KOALA.clusterId);
    expect(started).toHaveLength(1);
    expect(record!.share).toEqual({ capped: false, why: 'setup could not be given its share of this machine, so it uses all of it: Prometheus answered 503' });
    await provisioning.close();
  });

  it('does not lift the cap when a run was never capped, and drops stale lift retries once a newer run caps again', async () => {
    const uncapped = setUp();
    await uncapped.provisioning.start();
    const [first] = await uncapped.store.getProvisioning(KOALA.clusterId);
    uncapped.end(first!.workflowId!, 'Koala is set up');
    await uncapped.provisioning.settled(first!.id);
    expect(uncapped.cpu).toEqual(['cap', 'start']);
    await uncapped.provisioning.close();

    const raced = setUp({ liftFails: 1, share: async () => ({ capped: true, cores: 1, why: 'capped' }) });
    await raced.provisioning.start();
    const [run1] = await raced.store.getProvisioning(KOALA.clusterId);
    raced.end(run1!.workflowId!, 'failed');
    await raced.provisioning.settled(run1!.id);
    await raced.provisioning.again(KOALA.clusterId);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(raced.cpu).toEqual(['cap', 'start', 'lift', 'cap', 'start']);
    await raced.provisioning.close();
  });
});

describe('setting Koala up after its chart', () => {
  it('starts a run for a new chart revision when Koala starts, for its own cluster, and names the run\'s workflow on its record', async () => {
    const { provisioning, started, store } = setUp({ revision: 4 });
    await provisioning.start();

    const [record] = await store.getProvisioning(KOALA.clusterId);
    expect(started).toEqual([{ ownerId: 'owner-1', recordId: record!.id, target: KOALA, revision: 4, reason: 'revision' }]);
    expect(record).toMatchObject({ target: KOALA, revision: 4, reason: 'revision', state: 'running', workflowId: 'provision-machine-desk' });
    expect(record!.id).toMatch(/^provision-machine-desk~[0-9a-z]+$/);
    expect(record!.pieces.every((piece) => piece.state === 'waiting')).toBe(true);
    await provisioning.close();
  });

  it('starts nothing on a restart within a revision that was set up, or that failed, and waits for the person or the next revision', async () => {
    for (const state of ['up', 'failed'] as const) {
      const { provisioning, store, runs } = setUp({ revision: 4 });
      await store.openProvisioning(earlier(KOALA, 4, 'a', { workflowId: 'provision-machine-desk' }));
      await store.patchProvisioning('provision-machine-desk~a', { state, endedAt: '2026-11-17T09:30:00.000Z' });
      await provisioning.start();

      expect(runs.start).not.toHaveBeenCalled();
      expect(await store.getProvisioning(KOALA.clusterId)).toHaveLength(1);
      await provisioning.close();
    }
  });

  it('follows a run still under way when Koala restarts, rather than starting a second', async () => {
    const { provisioning, store, runs, followed } = setUp({ revision: 4 });
    await store.openProvisioning(earlier(KOALA, 4, 'a', { workflowId: 'provision-machine-desk' }));
    await provisioning.start();

    expect(runs.start).not.toHaveBeenCalled();
    expect(followed('provision-machine-desk')).toBe(true);
    await provisioning.close();
  });

  it('sets up its own revision once an earlier revision\'s run still under way when it starts has ended, and tells root that revision is set up', async () => {
    const { provisioning, store, runs, root, reported, end } = setUp({ revision: 5 });
    const ownStarted = new Promise<ProvisionRunInput>((begun) => {
      runs.start.mockImplementationOnce(async (input) => { begun(input); return provisionWorkflowId(input.target.clusterId); });
    });
    const ownSetUp = new Promise<void>((heard) => {
      root.setup.mockImplementation(async (report) => {
        reported.push(report);
        if (report.revision === 5 && report.progress.stage === 'set-up') heard();
        return { ok: true };
      });
    });
    await store.openProvisioning(earlier(KOALA, 1, 'a', { workflowId: 'provision-machine-desk' }));
    await provisioning.start();
    expect(runs.start).not.toHaveBeenCalled();

    await store.patchProvisioning('provision-machine-desk~a', { state: 'up', pieces: upPieces(earlier(KOALA, 1, 'a')), endedAt: '2026-11-18T10:05:00.000Z' });
    end('provision-machine-desk', 'Koala is set up');
    const input = await ownStarted;
    expect(input).toMatchObject({ target: KOALA, revision: 5, reason: 'revision' });

    const own = (await store.getProvisioningRun(input.recordId))!;
    const up = pieceHeard({ ...own, pieces: upPieces(own) }, setUpProgress(), '2026-11-18T10:09:00.000Z');
    await store.patchProvisioning(own.id, { pieces: up.pieces, state: up.state, endedAt: up.endedAt! });
    await ownSetUp;
    await provisioning.close();

    expect(reported.at(-1)).toEqual({ revision: 5, run: own.id, progress: setUpProgress() });
    expect(runs.start).toHaveBeenCalledTimes(1);
  });

  it('settles a run whose workflow ended without saying how its pieces ended as failed, with how it ended, the piece under way failed too', async () => {
    const { provisioning, store, end } = setUp();
    await provisioning.start();
    const [opened] = await store.getProvisioning(KOALA.clusterId);
    const working = pieceHeard(opened!, { stage: 'egress', title: 'The egress proxy', state: 'started', line: 'waiting for deployment/egress' }, '2026-11-18T10:00:30.000Z');
    await store.patchProvisioning(opened!.id, { pieces: working.pieces });

    const settled = provisioning.settled(opened!.id);
    end('provision-machine-desk', 'the setup\'s run was stopped');

    expect(await settled).toEqual({ state: 'failed', why: 'the setup\'s run was stopped' });
    const failed = await store.getProvisioningRun(opened!.id);
    expect(failed).toMatchObject({ state: 'failed', why: 'the setup\'s run was stopped' });
    expect(failed?.pieces.find((piece) => piece.key === 'egress')).toMatchObject({ state: 'failed', why: 'the setup\'s run was stopped' });
    await provisioning.close();
  });

  it('leaves a run that marked itself up as up when its workflow ends', async () => {
    const { provisioning, store, end } = setUp();
    await provisioning.start();
    const [opened] = await store.getProvisioning(KOALA.clusterId);
    const up = pieceHeard({ ...opened!, pieces: upPieces(opened!) }, setUpProgress(), '2026-11-18T10:09:00.000Z');
    await store.patchProvisioning(opened!.id, { pieces: up.pieces, state: up.state, endedAt: up.endedAt! });

    end('provision-machine-desk', 'the setup\'s run finished without saying how its pieces ended');

    expect(await provisioning.settled(opened!.id)).toEqual({ state: 'up' });
    expect(await store.getProvisioningRun(opened!.id)).toMatchObject({ state: 'up' });
    await provisioning.close();
  });

  it('fails a run that could not start, saying why, so the person sees it and can set Koala up again', async () => {
    const { provisioning, store, runs, told } = setUp();
    runs.start.mockRejectedValueOnce(new Error('Temporal is not reachable'));
    await provisioning.start();

    const [record] = await store.getProvisioning(KOALA.clusterId);
    expect(record).toMatchObject({ state: 'failed', why: 'the setup could not start: Temporal is not reachable' });
    expect(record).not.toHaveProperty('workflowId');
    expect(await provisioning.settled(record!.id)).toEqual({ state: 'failed', why: 'the setup could not start: Temporal is not reachable' });
    expect(told.at(-1)?.ownerId).toBe('owner-1');
    expect(told.at(-1)?.view).toMatchObject({ id: record!.id, state: 'failed' });
    await provisioning.close();
  });

  it('starts a run once Temporal answers again, as an upgrade or a rollback restarts it, rather than failing it for a start Temporal dropped', async () => {
    const again = reopening(0);
    const { provisioning, store, runs } = setUp({ startAgain: again });
    runs.start.mockRejectedValueOnce(Object.assign(new Error('14 UNAVAILABLE: Connection refused'), { code: 14 }));
    await provisioning.start();

    const [record] = await store.getProvisioning(KOALA.clusterId);
    expect(record?.state).toBe('running');
    expect(record?.workflowId).toBeDefined();
    expect(runs.start).toHaveBeenCalledTimes(2);
    await provisioning.close();
  });

  it('starts a run Koala stopped beside before naming its workflow, so one whose start is still under way elsewhere is joined, never failed', async () => {
    const { provisioning, store, runs, followed } = setUp({ revision: 4 });
    await store.openProvisioning(earlier(KOALA, 4, 'a'));
    await store.openProvisioning(earlier(LAB, 4, 'b'));
    await provisioning.start();

    expect(runs.start).toHaveBeenCalledWith({ ownerId: 'owner-1', recordId: 'provision-machine-desk~a', target: KOALA, revision: 4, reason: 'revision' });
    expect(runs.start).toHaveBeenCalledWith({ ownerId: 'owner-1', recordId: 'provision-machine-lab~b', target: LAB, revision: 4, reason: 'revision' });
    expect(await store.getProvisioningRun('provision-machine-desk~a')).toMatchObject({ state: 'running', workflowId: 'provision-machine-desk' });
    expect(await store.getProvisioningRun('provision-machine-lab~b')).toMatchObject({ state: 'running', workflowId: 'provision-machine-lab' });
    expect(followed('provision-machine-desk')).toBe(true);
    expect(followed('provision-machine-lab')).toBe(true);
    await provisioning.close();
  });

  it('fails a run Koala stopped beside only when starting it is refused, saying why', async () => {
    const { provisioning, store, runs } = setUp({ revision: 4 });
    await store.openProvisioning(earlier(LAB, 4, 'b'));
    runs.start.mockRejectedValueOnce(new Error('There is no procedure called "provision".'));
    await provisioning.start();

    expect(await store.getProvisioningRun('provision-machine-lab~b')).toMatchObject({ state: 'failed', why: 'the setup could not start: There is no procedure called "provision".' });
    await provisioning.close();
  });

  it('starts a run for a piece found missing or the person\'s ask even after the revision\'s run failed, and joins one under way', async () => {
    const { provisioning, store, started } = setUp({ revision: 4 });
    await store.openProvisioning(earlier(KOALA, 4, 'a'));
    await store.patchProvisioning('provision-machine-desk~a', { state: 'failed', why: 'Gitea: it never started', endedAt: '2026-11-17T09:30:00.000Z' });

    const missing = await provisioning.ensure(KOALA, 'missing');
    expect(missing).toMatchObject({ reason: 'missing', revision: 4, state: 'running', workflowId: 'provision-machine-desk' });
    expect(await provisioning.ensure(KOALA, 'asked')).toEqual(missing);
    expect(started.map((input) => input.reason)).toEqual(['missing']);

    const collector = await provisioning.ensure(LAB, 'missing');
    expect(collector).toMatchObject({ target: LAB, pieces: [{ key: 'monitoring', title: 'lab\'s collector', state: 'waiting' }, { key: 'gpus', title: 'lab\'s GPUs', state: 'waiting' }] });
    expect(started.map((input) => input.target)).toEqual([KOALA, LAB]);
    await provisioning.close();
  });

  it('starts one run when two ask at once', async () => {
    const { provisioning, started } = setUp();
    const [one, two] = await Promise.all([provisioning.ensure(KOALA, 'missing'), provisioning.ensure(KOALA, 'asked')]);
    expect(one.id).toBe(two.id);
    expect(started).toHaveLength(1);
    await provisioning.close();
  });

  it('sets up again the place a cluster\'s latest run was for, as the person asked, and knows no cluster it set nothing up on', async () => {
    const { provisioning, store, started } = setUp();
    await store.openProvisioning(earlier(LAB, 4, 'b'));
    await store.patchProvisioning('provision-machine-lab~b', { state: 'failed', why: 'lab\'s collector: no room', endedAt: '2026-11-17T09:30:00.000Z' });

    expect(await provisioning.again(LAB.clusterId)).toMatchObject({ target: LAB, reason: 'asked', state: 'running' });
    expect(started).toEqual([expect.objectContaining({ target: LAB, reason: 'asked' })]);
    expect(await provisioning.again('machine-nowhere')).toBeUndefined();
    await provisioning.close();
  });

  it('sets up again the pieces that are not up, the pieces that came up kept, on the same revision', async () => {
    const { provisioning, store, started } = setUp();
    let stopped = earlier(KOALA, 4, 'a');
    stopped = pieceHeard(stopped, { stage: 'egress', title: 'The egress proxy', state: 'done' }, '2026-11-17T09:10:00.000Z');
    stopped = pieceHeard(stopped, { stage: 'searxng', title: 'SearXNG, web search', state: 'failed', why: 'no room' }, '2026-11-17T09:20:00.000Z');
    await store.openProvisioning(runEnded(stopped, 'SearXNG, web search: no room', '2026-11-17T09:30:00.000Z'));

    const again = await provisioning.again(KOALA.clusterId);
    expect(again).toMatchObject({ target: KOALA, revision: 4, reason: 'asked', state: 'running' });
    expect(again?.pieces.slice(0, 2)).toEqual([stopped.pieces[0], { key: 'searxng', title: 'SearXNG, web search', state: 'waiting' }]);
    expect(started).toEqual([expect.objectContaining({ recordId: again?.id, revision: 4, reason: 'asked' })]);
    await provisioning.close();
  });

  it('sets its own cluster up again only when root says the owner asked for it there', async () => {
    const { provisioning, store, started, root } = setUp();
    await store.openProvisioning(earlier(KOALA, 4, 'a', { state: 'failed', why: 'SearXNG, web search: no room' }));
    root.setupAsked.mockResolvedValueOnce(undefined);
    expect(await provisioning.rootAsked()).toBeUndefined();
    expect(started).toEqual([]);
    root.setupAsked.mockResolvedValueOnce({ at: '2026-11-18T09:00:00.000Z' });
    expect(await provisioning.rootAsked()).toMatchObject({ target: KOALA, reason: 'asked', state: 'running', asked: '2026-11-18T09:00:00.000Z' });
    expect(started).toHaveLength(1);
    await provisioning.close();
  });

  it('sets up the revision a rollback put back when root asks, though a later revision\'s setup was the last it ran and its own was up', async () => {
    const { provisioning, store, started, root } = setUp({ revision: 1 });
    await store.openProvisioning(earlier(KOALA, 1, 'a', { state: 'up', pieces: upPieces(earlier(KOALA, 1, 'a')) }));
    await store.openProvisioning(earlier(KOALA, 3, 'bb', { state: 'up', pieces: upPieces(earlier(KOALA, 3, 'bb')) }));
    root.setupAsked.mockResolvedValue({ at: '2026-11-18T09:00:00.000Z' });
    const run = await provisioning.rootAsked();
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ revision: 1 });
    expect(run?.revision).toBe(1);
    await provisioning.close();
  });

  it('answers only an ask for the revision it runs, so a Koala\'s old copy still draining after a rollback leaves the ask to the new one', async () => {
    const old = setUp({ revision: 3 });
    await old.store.openProvisioning(earlier(KOALA, 3, 'a', { state: 'up', pieces: upPieces(earlier(KOALA, 3, 'a')) }));
    old.root.setupAsked.mockResolvedValue({ at: '2026-11-18T09:00:00.000Z', revision: 1 });
    expect(await old.provisioning.rootAsked()).toBeUndefined();
    expect(old.started).toHaveLength(0);
    await old.provisioning.close();
  });

  it('runs one setup for one ask heard twice at once, as root tells it and as it reconnects', async () => {
    const { provisioning, store, started, root } = setUp();
    await store.openProvisioning(earlier(KOALA, 4, 'a', { state: 'failed', why: 'The egress proxy: no room' }));
    root.setupAsked.mockResolvedValue({ at: '2026-11-18T09:00:00.000Z' });
    const [first, second] = await Promise.all([provisioning.rootAsked(), provisioning.rootAsked()]);
    expect(started).toHaveLength(1);
    expect(second?.id ?? first?.id).toBe(started[0]?.recordId);
    await provisioning.close();
  });

  it('answers an ask once: hearing it again on a reconnect after its run ended runs nothing, and a new ask runs again', async () => {
    const { provisioning, store, started, root } = setUp();
    await store.openProvisioning(earlier(KOALA, 4, 'a', { state: 'failed', why: 'The egress proxy: no room' }));
    root.setupAsked.mockResolvedValue({ at: '2026-11-18T09:00:00.000Z' });
    const answered = await provisioning.rootAsked();
    await store.patchProvisioning(answered!.id, { state: 'failed', why: 'The egress proxy: the state is locked', endedAt: '2026-11-18T10:05:00.000Z' });

    expect(await provisioning.rootAsked()).toBeUndefined();
    expect(started).toHaveLength(1);

    root.setupAsked.mockResolvedValue({ at: '2026-11-18T11:00:00.000Z' });
    expect(await provisioning.rootAsked()).toMatchObject({ reason: 'asked', state: 'running', asked: '2026-11-18T11:00:00.000Z' });
    expect(started).toHaveLength(2);
    await provisioning.close();
  });

  it('answers an ask heard while another setup runs with that run, and does not answer it again once that run ends', async () => {
    const { provisioning, store, started, root } = setUp();
    await store.openProvisioning(earlier(KOALA, 4, 'a'));
    root.setupAsked.mockResolvedValue({ at: '2026-11-18T09:00:00.000Z' });
    expect(await provisioning.rootAsked()).toMatchObject({ id: 'provision-machine-desk~a', asked: '2026-11-18T09:00:00.000Z' });
    await store.patchProvisioning('provision-machine-desk~a', { state: 'failed', why: 'The egress proxy: no room', endedAt: '2026-11-18T10:05:00.000Z' });
    expect(await provisioning.rootAsked()).toBeUndefined();
    expect(started).toEqual([]);
    await provisioning.close();
  });

  it('answers the latest run of each place, Koala\'s own first', async () => {
    const { provisioning, store } = setUp();
    await store.openProvisioning(earlier(LAB, 4, 'b'));
    await store.openProvisioning(earlier(KOALA, 3, 'a'));
    await store.patchProvisioning('provision-machine-desk~a', { state: 'up', endedAt: '2026-11-17T09:30:00.000Z' });
    await store.openProvisioning(earlier(KOALA, 4, 'cc'));

    expect((await provisioning.latest()).map((record) => record.id)).toEqual(['provision-machine-desk~cc', 'provision-machine-lab~b']);
  });

  it('shows each latest run as the card does, only those the viewer may see, a running one for an offline machine waiting for it by name', async () => {
    const { provisioning, store } = setUp();
    await store.saveCluster({ id: 'machine-lab', name: 'lab', machineId: 'device-lab', status: 'offline', ownerId: 'owner-1' });
    await store.openProvisioning(earlier(LAB, 4, 'b'));
    await store.openProvisioning(earlier(KOALA, 4, 'a'));
    await store.patchProvisioning('provision-machine-desk~a', { state: 'up', endedAt: '2026-11-17T09:30:00.000Z' });

    const shown = await provisioning.shown(() => true);
    expect(shown.map((view) => [view.id, view.waitsFor])).toEqual([['provision-machine-desk~a', undefined], ['provision-machine-lab~b', { machine: 'lab' }]]);
    expect(JSON.stringify(shown)).not.toContain('owner-1');
    expect(await provisioning.shown((ownerId) => ownerId !== 'owner-1')).toEqual([]);
    await provisioning.close();
  });

  it('tells the owner each time a run changes, as the card shows it', async () => {
    const { provisioning, store, told } = setUp();
    await provisioning.start();
    const [opened] = await store.getProvisioning(KOALA.clusterId);
    const settled = provisioning.settled(opened!.id);
    await store.patchProvisioning(opened!.id, { state: 'failed', why: 'Gitea: it never started', endedAt: '2026-11-18T10:05:00.000Z' }, true);
    await settled;

    expect(told.map(({ ownerId, view }) => `${ownerId} ${view.state} ${'workflowId' in view ? 'with ids' : 'without ids'} ${view.share ? 'with its share' : 'before its share'}`)).toEqual([
      'owner-1 running without ids before its share', 'owner-1 running without ids with its share', 'owner-1 running without ids with its share', 'owner-1 failed without ids with its share',
    ]);
    await provisioning.close();
  });

  it('knows no run it does not have when asked to wait for one', async () => {
    const { provisioning } = setUp();
    await expect(provisioning.settled('provision-nowhere~x')).rejects.toThrow('there is no setup run provision-nowhere~x');
  });

  it('tells root each line of its own cluster\'s setup in order, and that it is set up, once', async () => {
    const { provisioning, store, reported, rootHeard } = setUp();
    await provisioning.start();
    const [opened] = await store.getProvisioning(KOALA.clusterId);
    let record = opened!;
    for (const [at, change] of [[1, { state: 'started', line: 'deployment/egress-proxy: 0 of 1 ready' }], [2, { state: 'done' }]] as const) {
      record = pieceHeard(record, { stage: 'egress', title: 'The egress proxy', ...change }, '2026-11-18T10:00:30.000Z');
      await store.patchProvisioning(record.id, { pieces: record.pieces });
      await rootHeard(at);
    }
    const up = pieceHeard({ ...record, pieces: upPieces(record) }, setUpProgress(), '2026-11-18T10:09:00.000Z');
    await store.patchProvisioning(record.id, { pieces: up.pieces, state: up.state, endedAt: up.endedAt! });
    await provisioning.settled(record.id);
    await provisioning.close();

    const said = reported.map((report) => `${report.revision} ${report.progress.stage} ${report.progress.state}${report.progress.line ? ` ${report.progress.line}` : ''}`);
    expect(said.slice(0, 2)).toEqual(['4 egress started deployment/egress-proxy: 0 of 1 ready', '4 egress done']);
    expect(said.slice(2)).toEqual([...record.pieces.slice(1).map((piece) => `4 ${piece.key} done`), '4 set-up done']);
  });

  it('tells root where a run stopped when it ended without a piece failing, and nothing of another machine\'s collector', async () => {
    const { provisioning, store, reported, end } = setUp();
    await provisioning.ensure(LAB, 'missing');
    await provisioning.start();
    const [opened] = await store.getProvisioning(KOALA.clusterId);
    const settled = provisioning.settled(opened!.id);
    end('provision-machine-desk', 'the setup\'s run was stopped');
    await settled;
    await provisioning.close();

    expect(reported).toEqual([{ revision: 4, run: opened!.id, progress: { stage: 'egress', title: 'The egress proxy', state: 'failed', why: 'the setup\'s run was stopped' } }]);
  });

  it('tells root again on a restart how the setup it runs stands, and keeps on the setup, for its card, that root refused hearing how it ended', async () => {
    const { provisioning, store, reported, root, told, toldWhen } = setUp({ revision: 4 });
    await store.openProvisioning(earlier(KOALA, 4, 'a', { workflowId: 'provision-machine-desk' }));
    await store.patchProvisioning('provision-machine-desk~a', { state: 'up', pieces: upPieces(earlier(KOALA, 4, 'a')), endedAt: '2026-11-17T09:30:00.000Z' });
    root.setup.mockImplementation(async (report) => {
      reported.push(report);
      return report.progress.stage === 'set-up' ? { ok: false, status: 409, error: 'this Koala is moving' } : { ok: true };
    });
    await provisioning.start();
    await toldWhen((view) => view.root !== undefined);
    await provisioning.close();

    expect(reported.map((report) => report.progress.stage)).toEqual(['egress', 'searxng', 'crawl4ai', 'quickwit', 'qdrant', 'tei', 'gitea', 'verdaccio', 'infisical', 'monitoring', 'gpus', 'set-up']);
    const refused = { why: 'root refused hearing that Koala is set up: this Koala is moving (409)', at: expect.any(String) as unknown };
    expect((await store.getProvisioningRun('provision-machine-desk~a'))?.root).toEqual(refused);
    expect(told.at(-1)?.view).toMatchObject({ id: 'provision-machine-desk~a', root: refused });
  });

  it('drops a refusal from the setup once root takes a later line of it', async () => {
    const { provisioning, store, reported, root } = setUp({ revision: 4 });
    await store.openProvisioning(earlier(KOALA, 4, 'a', { workflowId: 'provision-machine-desk' }));
    await store.patchProvisioning('provision-machine-desk~a', { state: 'up', pieces: upPieces(earlier(KOALA, 4, 'a')), endedAt: '2026-11-17T09:30:00.000Z', root: { why: 'root refused hearing that Monitoring is up: no (400)', at: '2026-11-17T09:31:00.000Z' } });
    root.setup.mockImplementation(async (report) => {
      reported.push(report);
      return report.progress.stage === 'egress' ? { ok: false, status: 409, error: 'this Koala is moving' } : { ok: true };
    });
    await provisioning.start();
    await provisioning.close();

    expect(reported).toHaveLength(12);
    expect((await store.getProvisioningRun('provision-machine-desk~a'))?.root).toBeUndefined();
  });

  it('stops telling a root that never answers when it closes, writing no refusal of root\'s onto the setup', async () => {
    const { provisioning, store, root } = setUp({ revision: 4 });
    const asking = new Promise<AbortSignal | undefined>((asked) => {
      root.setup.mockImplementation((_report, signal) => {
        asked(signal);
        return new Promise((_done, refused) => { signal?.addEventListener('abort', () => refused(signal.reason), { once: true }); });
      });
    });
    await provisioning.start();
    const [opened] = await store.getProvisioning(KOALA.clusterId);
    await store.patchProvisioning(opened!.id, { pieces: pieceHeard(opened!, { stage: 'egress', title: 'The egress proxy', state: 'started', line: 'waiting for deployment/egress' }, '2026-11-18T10:00:30.000Z').pieces });
    const signal = await asking;
    expect(signal, 'root is asked with nothing that could stop the ask, so closing would wait on it forever').toBeInstanceOf(AbortSignal);

    await provisioning.close();
    expect(signal!.aborted).toBe(true);
    expect((await store.getProvisioningRun(opened!.id))?.root).toBeUndefined();
  });

  it('keeps on the setup that root could not be told, and tells root those lines with the next change', async () => {
    const { provisioning, store, reported, root, toldWhen } = setUp({ revision: 4 });
    let broken = true;
    root.setup.mockImplementation(async (report) => {
      if (broken) throw new Error('unable to verify the first certificate');
      reported.push(report);
      return { ok: true };
    });
    await provisioning.start();
    const [opened] = await store.getProvisioning(KOALA.clusterId);
    const started = pieceHeard(opened!, { stage: 'egress', title: 'The egress proxy', state: 'started', line: 'deployment/egress-proxy: 0 of 1 ready' }, '2026-11-18T10:00:30.000Z');
    await store.patchProvisioning(opened!.id, { pieces: started.pieces });
    await toldWhen((view) => view.id === opened!.id && view.root !== undefined);
    expect((await store.getProvisioningRun(opened!.id))?.root?.why).toBe('root could not be told that The egress proxy is under way: unable to verify the first certificate');
    expect(reported).toEqual([]);

    broken = false;
    const done = pieceHeard(started, { stage: 'egress', title: 'The egress proxy', state: 'done' }, '2026-11-18T10:01:00.000Z');
    await store.patchProvisioning(opened!.id, { pieces: done.pieces });
    await toldWhen((view) => view.id === opened!.id && view.root === undefined && view.pieces[0]?.state === 'up');
    await provisioning.close();

    expect(reported.map((report) => `${report.progress.stage} ${report.progress.state}`)).toEqual(['egress started', 'egress done']);
    expect((await store.getProvisioningRun(opened!.id))?.root).toBeUndefined();
  });

  it('shows on the card that its setup could not be read to tell root how it goes, and tells root once it can, though nothing changes after it', async () => {
    const { provisioning, store, reported, rootHeard, toldWhen } = setUp({ revision: 4, tellAgain: reopening(20) });
    await provisioning.start();
    const [opened] = await store.getProvisioning(KOALA.clusterId);
    const read = store.getProvisioningRun.bind(store);
    let broken = true;
    vi.spyOn(store, 'getProvisioningRun').mockImplementation(async (id) => {
      if (broken) throw new Error('connection 3 to mongo:27017 closed');
      return read(id);
    });
    const why = 'Koala could not read or write this setup to tell root how it goes: connection 3 to mongo:27017 closed';
    let shown = false;
    const cleared = toldWhen((view) => {
      if (view.root?.why === why) shown = true;
      return shown && view.root === undefined;
    });
    const started = pieceHeard(opened!, { stage: 'egress', title: 'The egress proxy', state: 'started', line: 'deployment/egress-proxy: 0 of 1 ready' }, '2026-11-18T10:00:30.000Z');
    await store.patchProvisioning(opened!.id, { pieces: started.pieces });
    await toldWhen((view) => view.id === opened!.id && view.pieces[0]?.state === 'working' && view.root?.why === why);
    expect(reported).toEqual([]);

    broken = false;
    await rootHeard(1);
    await cleared;
    await provisioning.close();
    expect(reported.map((report) => `${report.progress.stage} ${report.progress.state}`)).toEqual(['egress started']);
  });

  it('starts the run another process asked for by opening its record, once, while Koala is running', async () => {
    const { provisioning, store, runs, started, toldWhen } = setUp({ revision: 4 });
    await provisioning.start();
    const asks = new ProvisionAsks({ store, koala: { ownerId: 'owner-1', revision: 4 }, now: () => new Date('2026-11-18T11:00:00.000Z') });
    const named = new Promise<string>((done) => {
      const watching = store.watchProvisioning((record) => { if (record.target.clusterId === LAB.clusterId && record.workflowId) { void watching.close(); done(record.id); } });
    });
    const asked = await asks.ensure(LAB, 'missing');

    expect(await named).toBe(asked.id);
    await toldWhen((view) => view.id === asked.id && view.state === 'running');
    expect((await store.getProvisioningRun(asked.id))?.workflowId).toBe('provision-machine-lab');
    expect(started.filter((input) => input.recordId === asked.id)).toEqual([{ ownerId: 'owner-1', recordId: asked.id, target: LAB, revision: 4, reason: 'missing' }]);
    expect(runs.start).toHaveBeenCalledTimes(2);
    await provisioning.close();
  });

  it('never starts, reports, or lifts CPU for a newer revision\'s setup opened while this older revision is still running', async () => {
    const store = new MemoryInfrastructureStore();
    const oldRev = setUp({ store, revision: 1, share: async () => ({ capped: true, cores: 1, why: 'capped' }) });
    await oldRev.provisioning.start();
    const [rev1] = await store.getProvisioning(KOALA.clusterId);
    const rev1Up = pieceHeard({ ...rev1!, pieces: upPieces(rev1!) }, setUpProgress(), '2026-11-18T10:05:00.000Z');
    await store.patchProvisioning(rev1!.id, { pieces: rev1Up.pieces, state: rev1Up.state, endedAt: rev1Up.endedAt! });
    await oldRev.liftedOnce();
    await oldRev.rootHeard(rev1!.pieces.length + 1);
    const cpuBefore = oldRev.cpu.length;

    const rev2 = earlier(KOALA, 2, 'rev2');
    await store.openProvisioning(rev2);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(oldRev.started.filter((input) => input.revision === 2)).toEqual([]);
    expect((await store.getProvisioningRun(rev2.id))?.workflowId).toBeUndefined();
    const rev2Up = pieceHeard({ ...rev2, pieces: upPieces(rev2) }, setUpProgress(), '2026-11-18T10:09:00.000Z');
    await store.patchProvisioning(rev2.id, { pieces: rev2Up.pieces, state: rev2Up.state, endedAt: rev2Up.endedAt!, share: { capped: true, cores: 1, why: 'capped' } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(oldRev.reported.filter((report) => report.revision === 2)).toEqual([]);
    expect(oldRev.cpu.slice(cpuBefore)).toEqual([]);
    await oldRev.provisioning.close();
  });

  it('waits until this revision\'s rollout has replaced old pods before opening or starting any setup, and stops waiting when closed', async () => {
    let rolledOut!: () => void;
    let readyCalls = 0;
    const ready = () => {
      readyCalls += 1;
      return new Promise<void>((done) => { rolledOut = done; });
    };
    const { provisioning, store, started, root } = setUp({ revision: 2, ready });
    root.setupAsked.mockResolvedValue({ at: '2026-11-18T10:00:00.000Z', revision: 2 });

    const starting = provisioning.start();
    const asked = provisioning.rootAsked();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await store.getProvisioning(KOALA.clusterId)).toEqual([]);
    expect(started).toEqual([]);
    expect(readyCalls).toBe(1);

    rolledOut();
    await Promise.all([starting, asked]);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ revision: 2 });
    await provisioning.close();

    let abortSignal: AbortSignal | undefined;
    const closing = setUp({
      revision: 2,
      ready: (signal) => new Promise<void>((_done, reject) => {
        abortSignal = signal;
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
    });
    const pending = closing.provisioning.start();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await closing.provisioning.close();
    await pending;
    expect(abortSignal?.aborted).toBe(true);
    expect(await closing.store.getProvisioning(KOALA.clusterId)).toEqual([]);
    expect(closing.started).toEqual([]);
  });
});

describe('asking Koala to set a cluster up from a process that starts no runs', () => {
  it('opens a run for a piece found missing, naming no workflow, and joins one already under way on that cluster', async () => {
    const store = new MemoryInfrastructureStore();
    const asks = new ProvisionAsks({ store, koala: { ownerId: 'owner-1', revision: 4 }, now: () => new Date('2026-11-18T11:00:00.000Z') });
    const opened = await asks.ensure(LAB, 'missing');
    expect(opened).toMatchObject({ target: LAB, revision: 4, reason: 'missing', state: 'running', ownerId: 'owner-1' });
    expect(opened.workflowId).toBeUndefined();
    expect(await store.getProvisioningRun(opened.id)).toEqual(opened);
    expect((await asks.ensure(LAB, 'missing')).id).toBe(opened.id);
    expect(await store.getProvisioning(LAB.clusterId)).toHaveLength(1);
  });

  it('waits until the run it asked for ends, and answers how', async () => {
    const store = new MemoryInfrastructureStore();
    const asks = new ProvisionAsks({ store, koala: { ownerId: 'owner-1', revision: 4 } });
    const opened = await asks.ensure(LAB, 'missing');
    const settled = asks.settled(opened.id);
    const failed = runEnded(pieceHeard(opened, { stage: 'monitoring', title: 'lab\'s collector', state: 'failed', why: 'helm said no' }, '2026-11-18T11:02:00.000Z'), 'lab\'s collector: helm said no', '2026-11-18T11:02:00.000Z');
    await store.patchProvisioning(opened.id, { state: failed.state, pieces: failed.pieces, why: failed.why!, endedAt: failed.endedAt! });
    expect(await settled).toEqual({ state: 'failed', why: 'lab\'s collector: helm said no' });
  });
});

describe('a Koala\'s setup when the Koala stops', () => {
  it('ends the call that follows its setup\'s run and waits for it, so nothing of the setup still talks to Temporal once it has closed', async () => {
    const { provisioning, runs, followsEnded } = setUp();
    await provisioning.start();
    expect(runs.ended).toHaveBeenCalledTimes(1);
    const [workflowId, signal] = runs.ended.mock.calls[0]!;
    expect(signal?.aborted).toBe(false);
    await provisioning.close();
    expect(signal?.aborted).toBe(true);
    expect(followsEnded).toEqual([workflowId]);
  });

  it('breaks out of retrying a setup start when closing instead of sleeping for the retry window', async () => {
    const { provisioning, runs } = setUp({ startAgain: reopening(60_000) });
    runs.start.mockRejectedValue(Object.assign(new Error('14 UNAVAILABLE: Connection refused'), { code: 14 }));
    const starting = provisioning.start();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await provisioning.close();
    await starting;
    expect(runs.start).toHaveBeenCalledTimes(1);
  });
});

describe('following a Koala\'s setup to its end', () => {
  it('follows its run again once Temporal answers, saying why it waits, and settles it when the run ends', async () => {
    const { provisioning, store, runs, end, logged, dependencies } = setUp();
    let followedAgain!: () => void;
    const again = new Promise<void>((done) => { followedAgain = done; });
    const following = runs.ended.getMockImplementation()!;
    runs.ended.mockRejectedValueOnce(Object.assign(new Error('14 UNAVAILABLE: Connection refused'), { code: 14 }))
      .mockImplementationOnce((workflowId, signal) => { followedAgain(); return following(workflowId, signal); });
    let waited!: () => void;
    const waiting = new Promise<void>((done) => { waited = done; });
    const answering = dependencies.answering.bind(dependencies);
    vi.spyOn(dependencies, 'answering').mockImplementation((dependency, signal) => { waited(); return answering(dependency, signal); });
    await provisioning.start();
    const [record] = await store.getProvisioning(KOALA.clusterId);
    await waiting;
    expect(runs.ended).toHaveBeenCalledTimes(1);
    expect(logged).toContain(`[provisioning] ${record!.id}: the setup is recorded once Temporal answers again: it is unavailable: 14 UNAVAILABLE: Connection refused`);
    dependencies.answered('temporal');
    await again;
    expect(runs.ended).toHaveBeenCalledTimes(2);
    end(record!.workflowId!, 'the setup\'s run was stopped');
    expect(await provisioning.settled(record!.id)).toEqual({ state: 'failed', why: 'the setup\'s run was stopped' });
    await provisioning.close();
  });

  it('settles a setup failed with why when how its run ended can never be read, rather than following it for ever', async () => {
    const { provisioning, store, runs } = setUp();
    runs.ended.mockRejectedValueOnce(new TypeError('the run said nothing Koala can read'));
    await provisioning.start();
    const [record] = await store.getProvisioning(KOALA.clusterId);
    expect(await provisioning.settled(record!.id)).toEqual({ state: 'failed', why: 'Koala could not record how the setup ended: the run said nothing Koala can read' });
    await provisioning.close();
  });
});
