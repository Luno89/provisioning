import type { ProvisioningView, ProvisionReason, ProvisionReport, ProvisionRootRefusal, ProvisionTarget } from '@koala/engine-core/koala-install';
import type { MachineProgress } from '@koala/engine-core/machine-progress';
import { reopening, type Reopening } from '@koala/engine-core/reopening';
import { failureOf } from '@koala/engine-core/failures';
import { followThrough, runStamp, thrownFor, type DependencyWaits, type Watching } from '../../platform/index.js';
import {
  againPieces, askAnswered, heardPatch, openedRecord, progressSince, provisionedFor, provisioningView, provisionRunId, rootRefusal, rootReportOf, runEnded, startDecision,
  type Provisioned, type Provisioner, type ProvisioningRecord, type ProvisionRunInput,
} from '../lib/provisioning.js';
import type { SetupShare } from '../lib/setup-share.js';
import type { InfrastructureStore } from '../store.js';

import { machinesOffline, setupWaitsFor } from '../lib/machine-waits.js';
export interface ProvisionRuns {
  start(input: ProvisionRunInput): Promise<string>;
  ended(workflowId: string, signal: AbortSignal): Promise<string>;
}

export type RootAnswer = { ok: true } | { ok: false; status: number; error: string };

export interface SetupAskedOfRoot { at: string; revision?: number | undefined }

export interface ProvisionRoot {
  setup(report: ProvisionReport, signal: AbortSignal): Promise<RootAnswer>;
  setupAsked(): Promise<SetupAskedOfRoot | undefined>;
}

export interface SetupCpuControl {
  cap(): Promise<SetupShare>;
  lift(): Promise<void>;
}

export interface ProvisioningDeps {
  store: Pick<InfrastructureStore, 'getClusters' | 'getProvisioning' | 'getProvisioningRun' | 'openProvisioning' | 'patchProvisioning' | 'watchProvisioning'>;
  runs: ProvisionRuns;
  dependencies: DependencyWaits;
  root: ProvisionRoot;
  koala: { ownerId: string; clusterId: string; revision: number };
  changed(ownerId: string, view: ProvisioningView): void;
  log(line: string): void;
  cpu: SetupCpuControl;
  ready?: ((signal: AbortSignal) => Promise<void>) | undefined;
  now?: () => Date;
  tellAgain?: Reopening;
  startAgain?: Reopening;
  liftAgain?: Reopening;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export interface ProvisionAsksDeps {
  store: Pick<InfrastructureStore, 'getProvisioning' | 'getProvisioningRun' | 'openProvisioning' | 'watchProvisioning'>;
  koala: { ownerId: string; revision: number };
  now?: () => Date;
}

type Opening = { opened: ProvisioningRecord } | { joined: ProvisioningRecord };

interface Again {
  asked?: string | undefined;
}

async function openRun(deps: ProvisionAsksDeps, target: ProvisionTarget, reason: ProvisionReason, at: Date, runId: string, again?: Again): Promise<Opening> {
  const { ownerId, revision } = deps.koala;
  const records = await deps.store.getProvisioning(target.clusterId);
  const decision = startDecision(records, target, revision, reason);
  if (!decision.start) return { joined: 'running' in decision ? decision.running : decision.already };
  const pieces = again ? againPieces(records.at(-1), target, revision) : undefined;
  const opened = openedRecord({ ownerId, target, revision, reason, runId, at: at.toISOString(), pieces, asked: again?.asked });
  const open = await deps.store.openProvisioning(opened);
  return open.opened ? { opened } : { joined: open.running };
}

async function settledRun(store: ProvisionAsksDeps['store'], recordId: string): Promise<Provisioned> {
  let finish!: (record: ProvisioningRecord) => void;
  const ended = new Promise<ProvisioningRecord>((resolve) => { finish = resolve; });
  const watching = store.watchProvisioning((record) => {
    if (record.id === recordId && record.state !== 'running') finish(record);
  });
  try {
    await watching.ready;
    const now = await store.getProvisioningRun(recordId);
    if (!now) throw new Error(`there is no setup run ${recordId}`);
    if (now.state !== 'running') finish(now);
    const record = await ended;
    return provisionedFor([record], record.target.clusterId, record.revision);
  } finally {
    await watching.close();
  }
}

export class ProvisionAsks implements Provisioner {
  constructor(private readonly deps: ProvisionAsksDeps) {}

  async ensure(target: ProvisionTarget, reason: Exclude<ProvisionReason, 'revision'>): Promise<ProvisioningRecord> {
    const at = this.deps.now ? this.deps.now() : new Date();
    const run = await openRun(this.deps, target, reason, at, provisionRunId(target.clusterId, runStamp(at.getTime())));
    return 'opened' in run ? run.opened : run.joined;
  }

  settled(recordId: string): Promise<Provisioned> {
    return settledRun(this.deps.store, recordId);
  }
}

export class Provisioning implements Provisioner {
  private watching: Watching | undefined;
  private readonly following = new Set<string>();
  private readonly watches = new Set<Promise<void>>();
  private readonly starting = new Set<string>();
  private readonly toldRoot = new Map<string, ProvisioningRecord>();
  private readonly givenBack = new Set<string>();
  private capGeneration = 0;
  private readonly untold = new Map<string, MachineProgress[]>();
  private readonly unread = new Set<string>();
  private readonly tellAgain: Reopening;
  private telling: Promise<void> = Promise.resolve();
  private rollout: Promise<void> | undefined;
  private closed = false;
  private readonly stopping = new AbortController();

  constructor(private readonly deps: ProvisioningDeps) {
    this.tellAgain = deps.tellAgain ?? reopening();
  }

  private get koalaTarget(): ProvisionTarget {
    return { kind: 'koala', clusterId: this.deps.koala.clusterId };
  }

  private at(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  private isOwnRevision(record: ProvisioningRecord): boolean {
    return record.revision === this.deps.koala.revision;
  }

  private async waitReady(): Promise<void> {
    if (!this.deps.ready) return;
    this.rollout ??= this.deps.ready(this.stopping.signal).catch((err: unknown) => {
      this.rollout = undefined;
      throw err;
    });
    await this.rollout;
  }

  async start(): Promise<void> {
    try {
      await this.waitReady();
    } catch (err) {
      if (this.closed) return;
      throw err;
    }
    if (this.closed) return;
    if (!this.watching) {
      this.watching = this.deps.store.watchProvisioning((record) => this.heard(record));
      await this.watching.ready;
    }
    if (this.closed) return;
    for (const record of await this.deps.store.getProvisioning()) {
      if (record.state === 'running') await this.resume(record);
    }
    if (this.closed) return;
    const current = await this.startRun(this.koalaTarget, 'revision');
    if (this.isOwnRevision(current)) this.tellRoot(current);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.stopping.abort(new Error('this Koala is stopping, so it tells root no more of its setup'));
    await this.watching?.close();
    this.watching = undefined;
    await Promise.all([...this.watches]);
    await this.telling;
  }

  async ensure(target: ProvisionTarget, reason: Exclude<ProvisionReason, 'revision'>): Promise<ProvisioningRecord> {
    await this.waitReady();
    return this.startRun(target, reason);
  }

  async again(clusterId: string): Promise<ProvisioningRecord | undefined> {
    try {
      await this.waitReady();
    } catch (err) {
      if (this.closed) return undefined;
      throw err;
    }
    if (this.closed) return undefined;
    const record = (await this.deps.store.getProvisioning(clusterId)).at(-1);
    return record ? this.startRun(record.target, 'asked', {}) : undefined;
  }

  async rootAsked(): Promise<ProvisioningRecord | undefined> {
    const ask = await this.deps.root.setupAsked();
    if (!ask || (ask.revision !== undefined && ask.revision !== this.deps.koala.revision)) return undefined;
    try {
      await this.waitReady();
    } catch (err) {
      if (this.closed) return undefined;
      throw err;
    }
    if (this.closed) return undefined;
    const asked = ask.at;
    const records = await this.deps.store.getProvisioning(this.deps.koala.clusterId);
    if (askAnswered(records, asked)) return undefined;
    const run = await this.startRun(records.at(-1)?.target ?? this.koalaTarget, 'asked', { asked });
    if (run.asked === asked) return run;
    return (await this.deps.store.patchProvisioning(run.id, { asked }, true)) ?? run;
  }

  async shown(sees: (ownerId: string) => boolean): Promise<ProvisioningView[]> {
    const offline = machinesOffline(await this.deps.store.getClusters());
    return (await this.latest()).filter((record) => sees(record.ownerId)).map((record) => provisioningView(record, setupWaitsFor(record, offline)));
  }

  async latest(): Promise<ProvisioningRecord[]> {
    const byCluster = new Map<string, ProvisioningRecord>();
    for (const record of await this.deps.store.getProvisioning()) byCluster.set(record.target.clusterId, record);
    return [...byCluster.values()].sort((a, b) => Number(b.target.kind === 'koala') - Number(a.target.kind === 'koala') || a.startedAt.localeCompare(b.startedAt));
  }

  settled(recordId: string): Promise<Provisioned> {
    return settledRun(this.deps.store, recordId);
  }

  private heard(record: ProvisioningRecord): void {
    this.deps.changed(record.ownerId, provisioningView(record));
    if (record.target.kind === 'koala' && this.isOwnRevision(record)) this.tellRoot(record);
    if (record.target.kind === 'koala' && this.isOwnRevision(record) && record.state !== 'running' && record.share?.capped !== false && !this.givenBack.has(record.id)) this.giveBack(record.id, this.capGeneration);
    if (record.state === 'running' && record.workflowId) this.follow(record.id, record.workflowId);
    if (record.state === 'running' && !record.workflowId && this.isOwnRevision(record) && !this.closed) void this.startAsked(record.id);
    if (record.state !== 'running' && record.target.clusterId === this.deps.koala.clusterId && record.revision < this.deps.koala.revision && !this.closed) void this.startOwnRevision();
  }

  private async startOwnRevision(): Promise<void> {
    try {
      this.tellRoot(await this.startRun(this.koalaTarget, 'revision'));
    } catch (err) {
      this.deps.log(`[provisioning] Koala could not start setting itself up for chart revision ${this.deps.koala.revision} once the setup before it ended: ${messageOf(err)}`);
    }
  }

  private async startAsked(recordId: string): Promise<void> {
    if (this.starting.has(recordId)) return;
    this.starting.add(recordId);
    try {
      const record = await this.deps.store.getProvisioningRun(recordId);
      if (record?.state === 'running' && !record.workflowId && this.isOwnRevision(record)) await this.begin(record);
    } catch (err) {
      this.deps.log(`[provisioning] the setup ${recordId} another process asked for could not be started: ${messageOf(err)}`);
    } finally {
      this.starting.delete(recordId);
    }
  }

  private tellRoot(known: ProvisioningRecord): void {
    const recordId = known.id;
    this.telling = this.telling.then(async () => {
      if (this.closed) return;
      const record = await this.deps.store.getProvisioningRun(recordId);
      if (this.unread.delete(recordId)) {
        this.tellAgain.reset();
        if (record) this.deps.changed(record.ownerId, provisioningView(record));
      }
      if (!record) return;
      const fresh = progressSince(this.toldRoot.get(recordId), record);
      this.toldRoot.set(recordId, record);
      if (fresh.length === 0 || !rootReportOf(record, fresh[0]!)) return;
      const lines = [...(this.untold.get(recordId) ?? []), ...fresh];
      this.untold.delete(recordId);
      let refused: ProvisionRootRefusal | undefined;
      for (const [at, progress] of lines.entries()) {
        let answer: RootAnswer;
        try {
          answer = await this.deps.root.setup(rootReportOf(record, progress)!, this.stopping.signal);
        } catch (err) {
          this.untold.set(recordId, lines.slice(at));
          if (this.closed) return;
          refused = rootRefusal(progress, { thrown: messageOf(err) }, this.at().toISOString());
          break;
        }
        refused = answer.ok ? undefined : rootRefusal(progress, answer, this.at().toISOString());
      }
      if (refused?.why !== record.root?.why) await this.deps.store.patchProvisioning(recordId, { root: refused });
    }).catch((err: unknown) => {
      const why = `Koala could not read or write this setup to tell root how it goes: ${messageOf(err)}`;
      this.deps.log(`[provisioning] ${recordId}: ${why}; trying again in ${this.tellAgain.seconds} s`);
      this.unread.add(recordId);
      this.deps.changed(known.ownerId, { ...provisioningView(known), root: { why, at: this.at().toISOString() } });
      if (!this.closed) this.tellAgain.later(() => { if (!this.closed) this.tellRoot(known); });
    });
  }

  private async startRun(target: ProvisionTarget, reason: ProvisionReason, again?: Again): Promise<ProvisioningRecord> {
    const at = this.at();
    const runId = provisionRunId(target.clusterId, runStamp(at.getTime()));
    this.starting.add(runId);
    try {
      const run = await openRun(this.deps, target, reason, at, runId, again);
      return 'opened' in run ? await this.begin(run.opened) : run.joined;
    } finally {
      this.starting.delete(runId);
    }
  }

  private async resume(record: ProvisioningRecord): Promise<void> {
    if (this.isOwnRevision(record)) this.tellRoot(record);
    if (record.workflowId) {
      this.follow(record.id, record.workflowId);
      return;
    }
    if (!this.isOwnRevision(record)) return;
    if (this.starting.has(record.id)) return;
    this.starting.add(record.id);
    try {
      await this.begin(record);
    } finally {
      this.starting.delete(record.id);
    }
  }

  private async share(record: ProvisioningRecord): Promise<void> {
    this.capGeneration += 1;
    let share: SetupShare;
    try {
      share = await this.deps.cpu.cap();
    } catch (err) {
      share = { capped: false, why: `setup could not be given its share of this machine, so it uses all of it: ${messageOf(err)}` };
    }
    await this.deps.store.patchProvisioning(record.id, { share }, true);
  }

  private giveBack(recordId: string, generation: number, again: Reopening = this.deps.liftAgain ?? reopening()): void {
    if (this.capGeneration !== generation) return;
    this.givenBack.add(recordId);
    this.deps.cpu.lift().catch((err: unknown) => {
      if (this.capGeneration !== generation) return;
      const failure = failureOf(err);
      if (failure.kind === 'final' || this.closed) {
        this.deps.log(`[provisioning] the setup ${recordId} ended, and the cluster worker could not be given the whole machine back: ${messageOf(err)}`);
        return;
      }
      this.deps.log(`[provisioning] the setup ${recordId} ended; the cluster worker gets the whole machine back once ${failure.reason}, trying again in ${again.seconds} s`);
      again.later(() => { if (!this.closed && this.capGeneration === generation) this.giveBack(recordId, generation, again); });
    });
  }

  private async begin(record: ProvisioningRecord): Promise<ProvisioningRecord> {
    if (record.target.kind === 'koala') await this.share(record);
    let workflowId: string;
    const again = this.deps.startAgain ?? reopening();
    for (;;) {
      if (this.closed) return record;
      try {
        workflowId = await this.deps.runs.start({ ownerId: record.ownerId, recordId: record.id, target: record.target, revision: record.revision, reason: record.reason });
        break;
      } catch (err) {
        if (this.closed) return record;
        const failure = failureOf(err);
        if (failure.kind === 'final') return this.settle(record, `the setup could not start: ${messageOf(err)}`);
        this.deps.log(`the setup ${record.id} waits to start: ${failure.reason}; trying again in ${again.seconds} s`);
        await new Promise<void>((resume) => {
          if (this.stopping.signal.aborted) return resume();
          const done = () => { this.stopping.signal.removeEventListener('abort', done); resume(); };
          this.stopping.signal.addEventListener('abort', done, { once: true });
          void again.after().then(done);
        });
      }
    }
    const named = await this.deps.store.patchProvisioning(record.id, { workflowId }, true);
    return named ?? { ...record, workflowId };
  }

  private async settle(record: ProvisioningRecord, why: string): Promise<ProvisioningRecord> {
    const ended = runEnded(record, why, this.at().toISOString());
    return (await this.deps.store.patchProvisioning(record.id, heardPatch(record, ended), true)) ?? (await this.deps.store.getProvisioningRun(record.id)) ?? ended;
  }

  private follow(recordId: string, workflowId: string): void {
    if (this.following.has(recordId) || this.closed) return;
    this.following.add(recordId);
    const settleRunning = async (why: string): Promise<void> => {
      const record = await this.deps.store.getProvisioningRun(recordId);
      if (record?.state === 'running') await this.settle(record, why);
    };
    const running: Promise<void> = followThrough(async () => settleRunning(await this.ended(workflowId)), {
      what: 'the setup',
      waits: this.deps.dependencies,
      signal: this.stopping.signal,
      failed: settleRunning,
      log: (line) => this.deps.log(`[provisioning] ${recordId}: ${line}`),
    }).finally(() => {
      this.following.delete(recordId);
      this.watches.delete(running);
    });
    this.watches.add(running);
  }

  private async ended(workflowId: string): Promise<string> {
    try {
      return await this.deps.runs.ended(workflowId, this.stopping.signal);
    } catch (err) {
      if (this.stopping.signal.aborted) throw err;
      throw thrownFor(this.deps.dependencies, 'temporal', err);
    }
  }
}
