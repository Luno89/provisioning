import path from 'path';
import { WorkflowNotFoundError, type Client } from '@temporalio/client';
import { WorkflowExecutionAlreadyStartedError } from '@temporalio/common';
import { withWorkFor } from '@koala/engine-core/work-for';
import {
  failureOf, PLATFORM_OWNER, QUEUES, startedFor, thrownFor,
  type AppJobAction, type AppJobAsk, type AskWaiting, type ClusterMetadata, type Database, type DependencyId, type DependencyReporter, type DeploymentMetadata,
} from '../../platform/index.js';
import { executeDeployAppWorkflow } from '../../workflows/AppDeployWorkflow.js';
import { executeDestroyAppWorkflow } from '../../workflows/DestroyAppWorkflow.js';
import { executeResizeDiskWorkflow, executeSyncConfigWorkflow } from '../../workflows/SyncConfigWorkflow.js';
import { AppBusy, appJobId, askOf, jobUnderway, neverStarted, refusedWork, startedRecord, waitingOn, whatWasAsked, withoutAsk, type Asked } from '../lib/app-jobs.js';
import type { HandOver } from '../lib/cluster-places.js';
import { appJobArgs, withSettingDefaults, type JobPlace } from './app-job-args.js';

const WORKFLOWS = {
  'app-deploy': executeDeployAppWorkflow,
  'app-resize': executeResizeDiskWorkflow,
  'app-sync-config': executeSyncConfigWorkflow,
  'app-destroy': executeDestroyAppWorkflow,
} as const;

export const APP_JOB_QUEUE = QUEUES.cluster;

export const APP_JOB_STARTS = Object.values(WORKFLOWS).map((workflow) => ({ workflow, queue: APP_JOB_QUEUE }));

const LOG_MARKS: Record<AppJobAction, string> = { 'app-deploy': 'C3', 'app-resize': 'E5', 'app-sync-config': 'G7', 'app-destroy': 'D4' };

const NAMED: Record<AppJobAction, string> = { 'app-deploy': 'deploy', 'app-resize': 'disk resize', 'app-sync-config': 'settings change', 'app-destroy': 'removal' };

export type AppJobOutcome =
  | { started: string; deployment: DeploymentMetadata }
  | { waiting: AskWaiting; deployment: DeploymentMetadata }
  | { failed: string; deployment: DeploymentMetadata };

export class AppJobRefused extends Error {
  readonly status = 502;

  constructor(why: string) {
    super(why);
    this.name = 'AppJobRefused';
  }
}

const readsTheDatabase = (err: unknown): boolean => /^Mongo/.test((err as Error | undefined)?.name ?? '');

class PlaceUnread extends Error {
  constructor(readonly dependency: DependencyId, override readonly cause: unknown) {
    super((cause as Error).message ?? String(cause));
    this.name = 'PlaceUnread';
  }
}

export interface AppJobsDeps {
  db: Database;
  client: () => Pick<Client, 'workflow'> | undefined;
  handOver: (clusterId: string) => Promise<HandOver>;
  clusterById: (id: string) => Promise<ClusterMetadata | undefined>;
  logDir: string;
  told: (ownerId: string | undefined) => void;
  dependencies?: DependencyReporter | undefined;
  now?: (() => Date) | undefined;
}

export class AppJobs {
  private readonly starting = new Map<string, { action: AppJobAction; token: symbol }>();

  constructor(private readonly deps: AppJobsDeps) {}

  async ask(dep: DeploymentMetadata, action: AppJobAction, given: Asked & { handed?: HandOver | undefined } = {}): Promise<AppJobOutcome> {
    if (dep.asked?.action === action) {
      const { refused: _refused, waiting: _waiting, signInOnly: onlySignInKept, ...kept } = dep.asked;
      const again: AppJobAsk = { ...kept, ...whatWasAsked({ ...given, signInOnly: onlySignInKept && given.signInOnly }) };
      return this.again({ ...dep, asked: again }, again, given.handed);
    }
    if (dep.asked?.refused) return this.ask(withoutAsk(dep), action, given);
    const holding = this.starting.get(dep.id);
    if (holding && action !== 'app-destroy') throw new AppBusy(dep.name, holding.action);
    const underway = jobUnderway(dep);
    if (underway) throw new AppBusy(dep.name, underway);
    const filled = action === 'app-destroy' ? dep : withSettingDefaults(dep);
    const ask = askOf(filled, action, { at: this.now().toISOString(), logPath: this.logPathFor(action), ...whatWasAsked(given) });
    const args = appJobArgs(filled, ask, await this.placeOf(filled, given.handed).catch((err: unknown) => {
      throw err instanceof PlaceUnread ? thrownFor(this.deps.dependencies, err.dependency, err.cause) : err;
    }));
    return this.holding(dep.id, action, async () => {
      const asked: DeploymentMetadata = { ...filled, asked: ask };
      await this.deps.db.infrastructure.saveDeployment(asked);
      this.deps.told(dep.ownerId);
      return this.launch(asked, ask, args);
    });
  }

  private async again(dep: DeploymentMetadata, ask: AppJobAsk, handed?: HandOver): Promise<AppJobOutcome> {
    const holding = this.starting.get(dep.id);
    if (holding) throw new AppBusy(dep.name, holding.action);
    return this.holding(dep.id, ask.action, async () => {
      await this.deps.db.infrastructure.saveDeployment(dep);
      return this.resume(dep, ask, handed);
    });
  }

  private async holding<T>(id: string, action: AppJobAction, work: () => Promise<T>): Promise<T> {
    const token = Symbol(id);
    this.starting.set(id, { action, token });
    try {
      return await work();
    } finally {
      if (this.starting.get(id)?.token === token) this.starting.delete(id);
    }
  }

  async endNeverStarted(): Promise<void> {
    for (const dep of await this.deps.db.infrastructure.getDeployments()) {
      const stuck = neverStarted(dep);
      if (stuck && !this.starting.has(dep.id)) await this.ended(dep, stuck);
    }
  }

  async startAsked(): Promise<void> {
    if (!this.deps.client()) return;
    const asked = (await this.deps.db.infrastructure.getDeployments()).filter((dep) => dep.asked).map((dep) => dep.id);
    const failed: string[] = [];
    for (const id of asked) {
      if (this.starting.has(id)) continue;
      try {
        const current = await this.current(id);
        const ask = current?.asked;
        if (!current || !ask || ask.refused) continue;
        await this.holding(id, ask.action, () => this.resume(current, ask));
      } catch (err) {
        failed.push(`${id}: ${(err as Error).message}`);
      }
    }
    if (failed.length) throw new Error(`these asks are started when what they wait on answers again: ${failed.join('; ')}`);
  }

  async withdraw(dep: DeploymentMetadata): Promise<'withdrawn' | 'nothing-asked'> {
    const current = await this.current(dep.id);
    const ask = current?.asked;
    if (!current || !ask) return 'nothing-asked';
    if (ask.action === 'app-deploy' && !current.temporalWorkflowId && ask.generation === 1) await this.deps.db.infrastructure.deleteDeployment(current.id);
    else await this.deps.db.infrastructure.saveDeployment(withoutAsk(current));
    await this.stop(appJobId(current.id, ask.generation));
    this.deps.told(current.ownerId);
    return 'withdrawn';
  }

  private async stop(workflowId: string): Promise<void> {
    const client = this.deps.client();
    if (!client) return;
    await client.workflow.getHandle(workflowId).cancel().catch((err: unknown) => {
      if (!(err instanceof WorkflowNotFoundError)) throw err;
    });
  }

  private async current(id: string): Promise<DeploymentMetadata | undefined> {
    return (await this.deps.db.infrastructure.getDeployments()).find((one) => one.id === id);
  }

  private async resume(dep: DeploymentMetadata, ask: AppJobAsk, handed?: HandOver): Promise<AppJobOutcome> {
    const cantStart = (err: unknown) => `the ${NAMED[ask.action]} asked for at ${ask.at} could not be started: ${(err as Error).message}`;
    let place: JobPlace;
    try {
      place = await this.placeOf(dep, handed);
    } catch (err) {
      const thrown = thrownFor(this.deps.dependencies, err instanceof PlaceUnread ? err.dependency : 'cluster', err instanceof PlaceUnread ? err.cause : err);
      if (failureOf(thrown).kind === 'temporary') return this.wait(dep, ask, waitingOn(thrown, this.now(), err instanceof PlaceUnread ? err.dependency : 'cluster'));
      return this.refuse(dep, ask, cantStart(thrown));
    }
    let args: Record<string, unknown>;
    try {
      args = appJobArgs(dep, ask, place);
    } catch (err) {
      return this.refuse(dep, ask, cantStart(err));
    }
    return this.launch(dep, ask, args);
  }

  private async launch(dep: DeploymentMetadata, ask: AppJobAsk, args: Record<string, unknown>): Promise<AppJobOutcome> {
    const client = this.deps.client();
    const workflowId = appJobId(dep.id, ask.generation);
    if (!client) return this.wait(dep, ask, { dependency: 'temporal', name: 'Temporal', since: this.now().toISOString(), reason: 'this backend has not reached Temporal yet' });
    try {
      await withWorkFor({ project: dep.gitappProjectId }, () => client.workflow.start(WORKFLOWS[ask.action], {
        workflowId,
        taskQueue: APP_JOB_QUEUE,
        args: [args as never],
        ...startedFor(dep.ownerId ?? PLATFORM_OWNER),
        workflowIdReusePolicy: 'REJECT_DUPLICATE',
        workflowIdConflictPolicy: 'USE_EXISTING',
      }));
    } catch (err) {
      if (!(err instanceof WorkflowExecutionAlreadyStartedError)) {
        const thrown = thrownFor(this.deps.dependencies, 'temporal', err);
        if (failureOf(thrown).kind === 'temporary') return this.wait(dep, ask, waitingOn(thrown, this.now()));
        return this.refuse(dep, ask, `the ${NAMED[ask.action]} could not be started: ${(thrown as Error).message}`, workflowId);
      }
    }
    return this.named(dep, ask, workflowId);
  }

  private async named(dep: DeploymentMetadata, ask: AppJobAsk, workflowId: string): Promise<AppJobOutcome> {
    const current = await this.current(dep.id);
    if (current?.temporalWorkflowId === workflowId) return { started: workflowId, deployment: current };
    if (!current || current.asked?.generation !== ask.generation || current.asked.action !== ask.action) {
      await this.stop(workflowId);
      return { failed: `the ${NAMED[ask.action]} was withdrawn as it started, so it was stopped`, deployment: current ?? dep };
    }
    const started = startedRecord(current, ask);
    try {
      await this.deps.db.infrastructure.saveDeployment(started);
    } catch (err) {
      throw thrownFor(this.deps.dependencies, 'mongo', err);
    }
    this.deps.told(dep.ownerId);
    return { started: workflowId, deployment: started };
  }

  private async wait(dep: DeploymentMetadata, ask: AppJobAsk, waiting: AskWaiting): Promise<AppJobOutcome> {
    const waits: DeploymentMetadata = { ...dep, asked: { ...ask, waiting } };
    await this.deps.db.infrastructure.saveDeployment(waits);
    this.deps.told(dep.ownerId);
    return { waiting, deployment: waits };
  }

  private async refuse(dep: DeploymentMetadata, ask: AppJobAsk, why: string, byTemporal?: string): Promise<AppJobOutcome> {
    const at = this.now().toISOString();
    const { waiting: _waiting, ...kept } = ask;
    const refused: DeploymentMetadata = { ...dep, asked: { ...kept, refused: { why, at } } };
    await this.deps.db.infrastructure.saveDeployment(refused);
    if (byTemporal) await this.deps.db.infrastructure.addWorkFailure(refusedWork(byTemporal, dep.ownerId ?? PLATFORM_OWNER, `The ${NAMED[ask.action]} of ${dep.name} was refused by Temporal`, why, at));
    this.deps.told(dep.ownerId);
    return { failed: why, deployment: refused };
  }

  async refusedUntouched(dep: DeploymentMetadata, action: AppJobAction, why: string): Promise<Pick<DeploymentMetadata, 'asked'>> {
    if ((await this.current(dep.id))?.asked) return {};
    const at = this.now().toISOString();
    return { asked: { ...askOf(dep, action, { at, logPath: this.logPathFor(action) }), refused: { why, at } } };
  }

  private async ended(dep: DeploymentMetadata, why: string): Promise<void> {
    await this.deps.db.infrastructure.saveDeployment({ ...dep, status: 'failed', failure: why });
    this.deps.told(dep.ownerId);
  }

  private async placeOf(dep: DeploymentMetadata, handed?: HandOver): Promise<JobPlace> {
    const read = async <T>(dependency: DependencyId, reading: () => Promise<T>): Promise<T> => {
      try {
        return await reading();
      } catch (err) {
        throw new PlaceUnread(dependency, err);
      }
    };
    return {
      handed: handed ?? await read('cluster', () => this.deps.handOver(dep.clusterId)).catch((err: unknown) => {
        throw err instanceof PlaceUnread && readsTheDatabase(err.cause) ? new PlaceUnread('mongo', err.cause) : err;
      }),
      cluster: await read('mongo', () => this.deps.clusterById(dep.clusterId)),
      all: await read('mongo', () => this.deps.db.infrastructure.getDeployments()),
    };
  }

  private logPathFor(action: AppJobAction): string {
    return path.join(this.deps.logDir, `${this.now().getTime()}-${Math.random().toString(36).slice(2)}-${LOG_MARKS[action]}.log`);
  }

  private now(): Date {
    return (this.deps.now ?? (() => new Date()))();
  }
}
