import path from 'path';
import type { Client } from '@temporalio/client';
import { withWorkFor } from '@koala/engine-core/work-for';
import {
  failureOf, PLATFORM_OWNER, QUEUES, startedFor, thrownFor,
  type AppJobAction, type AppJobAsk, type AskWaiting, type ClusterMetadata, type Database, type DependencyReporter, type DeploymentMetadata,
} from '../../platform/index.js';
import { executeDeployAppWorkflow } from '../../workflows/AppDeployWorkflow.js';
import { executeDestroyAppWorkflow } from '../../workflows/DestroyAppWorkflow.js';
import { executeResizeDiskWorkflow } from '../../workflows/ResizeDiskWorkflow.js';
import { executeSyncConfigWorkflow } from '../../workflows/SyncConfigWorkflow.js';
import { AppBusy, appJobId, askOf, jobUnderway, neverStarted, startedRecord, waitingOn, withoutAsk } from '../lib/app-jobs.js';
import type { HandOver } from '../lib/cluster-places.js';
import { appJobArgs, type JobPlace } from './app-job-args.js';

const WORKFLOWS = {
  'app-deploy': executeDeployAppWorkflow,
  'app-resize': executeResizeDiskWorkflow,
  'app-sync-config': executeSyncConfigWorkflow,
  'app-destroy': executeDestroyAppWorkflow,
} as const;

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
  private readonly starting = new Set<string>();

  constructor(private readonly deps: AppJobsDeps) {}

  async ask(dep: DeploymentMetadata, action: AppJobAction, given: { newStorage?: Record<string, string> | undefined; handed?: HandOver | undefined } = {}): Promise<AppJobOutcome> {
    if (dep.asked?.action === action) {
      const again: AppJobAsk = { ...dep.asked, ...(given.newStorage ? { newStorage: given.newStorage } : {}) };
      return this.again({ ...dep, asked: again }, again, given.handed);
    }
    const underway = jobUnderway(dep);
    if (underway) throw new AppBusy(dep.name, underway);
    const ask = askOf(dep, action, { at: this.now().toISOString(), logPath: this.logPathFor(action), newStorage: given.newStorage });
    const args = appJobArgs(dep, ask, await this.placeOf(dep, given.handed));
    this.starting.add(dep.id);
    try {
      const asked: DeploymentMetadata = { ...dep, asked: ask };
      await this.deps.db.infrastructure.saveDeployment(asked);
      this.deps.told(dep.ownerId);
      return await this.launch(asked, ask, args);
    } finally {
      this.starting.delete(dep.id);
    }
  }

  private async again(dep: DeploymentMetadata, ask: AppJobAsk, handed?: HandOver): Promise<AppJobOutcome> {
    if (this.starting.has(dep.id)) throw new AppBusy(dep.name, ask.action);
    this.starting.add(dep.id);
    try {
      await this.deps.db.infrastructure.saveDeployment(dep);
      return await this.resume(dep, ask, handed);
    } finally {
      this.starting.delete(dep.id);
    }
  }

  async endNeverStarted(): Promise<void> {
    for (const dep of await this.deps.db.infrastructure.getDeployments()) {
      const stuck = neverStarted(dep);
      if (stuck && !this.starting.has(dep.id)) await this.refuse(dep, stuck);
    }
  }

  async startAsked(): Promise<void> {
    if (!this.deps.client()) return;
    for (const dep of await this.deps.db.infrastructure.getDeployments()) {
      if (!dep.asked || this.starting.has(dep.id)) continue;
      this.starting.add(dep.id);
      try {
        await this.resume(dep, dep.asked);
      } finally {
        this.starting.delete(dep.id);
      }
    }
  }

  async withdraw(dep: DeploymentMetadata): Promise<'withdrawn' | 'nothing-asked'> {
    const ask = dep.asked;
    if (!ask) return 'nothing-asked';
    if (ask.action === 'app-deploy' && !dep.temporalWorkflowId && ask.generation === 1) await this.deps.db.infrastructure.deleteDeployment(dep.id);
    else await this.deps.db.infrastructure.saveDeployment(withoutAsk(dep));
    this.deps.told(dep.ownerId);
    return 'withdrawn';
  }

  private async resume(dep: DeploymentMetadata, ask: AppJobAsk, handed?: HandOver): Promise<AppJobOutcome> {
    let args: Record<string, unknown>;
    try {
      args = appJobArgs(dep, ask, await this.placeOf(dep, handed));
    } catch (err) {
      return this.refuse(dep, `the ${NAMED[ask.action]} asked for at ${ask.at} could not be started: ${(err as Error).message}`);
    }
    return this.launch(dep, ask, args);
  }

  private async launch(dep: DeploymentMetadata, ask: AppJobAsk, args: Record<string, unknown>): Promise<AppJobOutcome> {
    const client = this.deps.client();
    const workflowId = appJobId(dep.id, ask.generation);
    if (!client) return this.wait(dep, ask, { dependency: 'temporal', since: this.now().toISOString(), reason: 'this backend has not reached Temporal yet' });
    try {
      await withWorkFor({ project: dep.gitappProjectId }, () => client.workflow.start(WORKFLOWS[ask.action], {
        workflowId,
        taskQueue: QUEUES.cluster,
        args: [args as never],
        ...startedFor(dep.ownerId ?? PLATFORM_OWNER),
        workflowIdConflictPolicy: 'USE_EXISTING',
      }));
    } catch (err) {
      const thrown = thrownFor(this.deps.dependencies, 'temporal', err);
      if (failureOf(thrown).kind === 'temporary') return this.wait(dep, ask, waitingOn(thrown, this.now()));
      return this.refuse(dep, `the ${NAMED[ask.action]} could not be started: ${(thrown as Error).message}`);
    }
    return this.named(dep, ask, workflowId);
  }

  private async named(dep: DeploymentMetadata, ask: AppJobAsk, workflowId: string): Promise<AppJobOutcome> {
    const current = (await this.deps.db.infrastructure.getDeployments()).find((one) => one.id === dep.id);
    if (!current || current.asked?.generation !== ask.generation) {
      await this.deps.client()?.workflow.getHandle(workflowId).cancel();
      return { failed: `the ${NAMED[ask.action]} was withdrawn as it started, so it was stopped`, deployment: current ?? dep };
    }
    const started = startedRecord(current, ask);
    await this.deps.db.infrastructure.saveDeployment(started);
    this.deps.told(dep.ownerId);
    return { started: workflowId, deployment: started };
  }

  private async wait(dep: DeploymentMetadata, ask: AppJobAsk, waiting: AskWaiting): Promise<AppJobOutcome> {
    const waits: DeploymentMetadata = { ...dep, asked: { ...ask, waiting } };
    await this.deps.db.infrastructure.saveDeployment(waits);
    this.deps.told(dep.ownerId);
    return { waiting, deployment: waits };
  }

  private async refuse(dep: DeploymentMetadata, why: string): Promise<AppJobOutcome> {
    const failed: DeploymentMetadata = { ...withoutAsk(dep), status: 'failed', failure: why };
    await this.deps.db.infrastructure.saveDeployment(failed);
    this.deps.told(dep.ownerId);
    return { failed: why, deployment: failed };
  }

  private async placeOf(dep: DeploymentMetadata, handed?: HandOver): Promise<JobPlace> {
    return {
      handed: handed ?? await this.deps.handOver(dep.clusterId),
      cluster: await this.deps.clusterById(dep.clusterId),
      all: await this.deps.db.infrastructure.getDeployments(),
    };
  }

  private logPathFor(action: AppJobAction): string {
    return path.join(this.deps.logDir, `${this.now().getTime()}-${Math.random().toString(36).slice(2)}-${LOG_MARKS[action]}.log`);
  }

  private now(): Date {
    return (this.deps.now ?? (() => new Date()))();
  }
}
