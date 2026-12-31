import { Context } from '@temporalio/activity';
import { Runtime, type Worker } from '@temporalio/worker';
import type { BlobReach, Keyring } from '@koala/engine-core/payloads';
import { bearerMetadata, connectTemporal, createWorker } from '@koala/engine-core/temporal';
import { untilTemporalSetUp } from '@koala/engine-core/temporal-setup';
import { executeTool, stopWorkOf, type MachineWorkStop, type MachineWorkStopped, type ExternalAgentStepArgs, type ExternalAgentStepResult, type MachineClusterOp, type MachineClusterResult, type MachineGitOp, type MachineGitResult, type ToolContract } from '@koala/engine-core';
import { createLocalFsDriver } from './local-fs-driver.js';
import type { ExternalAgentSessions } from './external-agents.js';
import { holding, type IdleGate } from './idle-gate.js';

export interface DeviceToolCall {
  ticket: { runId: string; ownerId: string; agentSlug: string };
  nodeId: string;
  name: string;
  arguments: string;
  callId?: string;
  granted?: string[];
  environment?: {
    scope?: { deviceId?: string; path?: string; worktree?: string };
  };
}

export interface DeviceToolOutcome {
  ok: boolean;
  digest: string;
  content?: string;
}

export const DEVICE_TOOLS: ToolContract[] = [
  { name: 'run_command', description: 'Run a shell command; it runs until it ends unless timeoutSeconds is given', binding: 'environment', requires: { terminal: true } },
  { name: 'read_file', description: 'Read a file', binding: 'environment', requires: { filesystem: true } },
  { name: 'write_file', description: 'Write a file', binding: 'environment', requires: { filesystem: true } },
  { name: 'list_dir', description: 'List a directory', binding: 'environment', requires: { filesystem: true } },
  { name: 'delete_file', description: 'Delete a file', binding: 'environment', requires: { filesystem: true } },
];

export interface DeviceActivitiesOptions {
  rootDir: string;
  deviceId: string;
  hides: () => Promise<readonly string[]>;
  languages?: string[];
  externalAgents?: ExternalAgentSessions | undefined;
  git?: ((op: MachineGitOp) => Promise<MachineGitResult>) | undefined;
  cluster?: ((op: MachineClusterOp) => Promise<MachineClusterResult>) | undefined;
  gate?: IdleGate | undefined;
}

export const HEARTBEAT_MS = 10_000;

export const DRAIN_CEILING = '720h';

const activityContext = (): Context | undefined => {
  try {
    return Context.current();
  } catch {
    return undefined;
  }
};

export function createDeviceActivities(options: DeviceActivitiesOptions) {
  const activities = {
    async ExternalAgentActivity(args: ExternalAgentStepArgs): Promise<ExternalAgentStepResult> {
      if (!options.externalAgents) return { state: 'failed', error: 'this machine runs no external agents', events: [] };
      const context = activityContext();
      return options.externalAgents.step(args, () => context?.heartbeat(), context?.info.workflowExecution?.workflowId);
    },

    async StopMachineWorkActivity({ workflowIds }: MachineWorkStop): Promise<MachineWorkStopped> {
      const why = 'Koala asked this machine to stop the work of a project being deleted';
      const [programs, sessions] = await Promise.all([stopWorkOf(workflowIds, why), options.externalAgents ? options.externalAgents.stopWorkflows(workflowIds) : []]);
      return { killed: [...new Set([...programs, ...sessions])] };
    },

    async MachineGitActivity(op: MachineGitOp): Promise<MachineGitResult> {
      if (!options.git) return { ok: false, error: 'this machine cannot fetch or push a project\'s work' };
      return options.git(op);
    },

    async MachineClusterActivity(op: MachineClusterOp): Promise<MachineClusterResult> {
      if (!options.cluster) return { state: 'absent' };
      return options.cluster(op);
    },

    async EngineToolActivity(args: DeviceToolCall): Promise<DeviceToolOutcome> {
      const scope = args.environment?.scope;

      const driver = createLocalFsDriver({
        rootDir: options.rootDir,
        deviceId: options.deviceId,
        hides: options.hides,
        ...(options.languages ? { languages: options.languages } : {}),
        ...(scope?.path || scope?.worktree
          ? {
            scope: {
              ...(scope.path ? { path: scope.path } : {}),
              ...(scope.worktree ? { worktree: scope.worktree } : {}),
            },
          }
          : {}),
      });

      const context = activityContext();
      const beating = context ? setInterval(() => context.heartbeat(), HEARTBEAT_MS) : undefined;
      const outcome = await executeTool({
        name: args.name,
        arguments: args.arguments,
        granted: args.granted ?? [],
        catalogue: DEVICE_TOOLS,
        driver,
        ...(context ? { signal: context.cancellationSignal } : {}),
      }).finally(() => { if (beating) clearInterval(beating); });

      return {
        ok: outcome.ok,
        digest: outcome.digest,
        ...(outcome.content === undefined ? {} : { content: outcome.content }),
      };
    },
  };
  const { gate } = options;
  if (!gate) return activities;
  return {
    ExternalAgentActivity: (args: ExternalAgentStepArgs) => holding(gate, 'an external agent step', () => activities.ExternalAgentActivity(args)),
    MachineGitActivity: (op: MachineGitOp) => holding(gate, 'a git fetch or push', () => activities.MachineGitActivity(op)),
    MachineClusterActivity: (op: MachineClusterOp) => holding(gate, op.kind === 'start' ? 'starting its cluster' : 'stopping its cluster', () => activities.MachineClusterActivity(op)),
    EngineToolActivity: (args: DeviceToolCall) => holding(gate, 'a tool call', () => activities.EngineToolActivity(args)),
    StopMachineWorkActivity: activities.StopMachineWorkActivity,
  };
}

export interface TemporalTls {
  ca: string;
  serverName: string;
}

export interface DeviceWorkerOptions extends DeviceActivitiesOptions {
  address: string;
  tls: TemporalTls;
  token: string;
  payloads: { ring: Keyring; blobs: BlobReach };
  namespace?: string | undefined;
  onReady?: ((queue: string) => void) | undefined;
  say: (line: string) => void;
}

export const deviceQueue = (deviceId: string): string => `device-${deviceId}`;

export interface DeviceWorker extends Worker {
  setToken(token: string): Promise<void>;
  untilFailed(): Promise<void>;
}

interface WorkerStates {
  stateSubject: { subscribe(heard: (state: string) => void): { unsubscribe(): void } };
}

export function untilWorkerFailed(worker: Worker): Promise<void> {
  const { stateSubject } = worker as unknown as WorkerStates;
  return new Promise((failed) => {
    const watching = stateSubject.subscribe((state) => {
      if (state !== 'FAILED') return;
      failed();
      queueMicrotask(() => watching.unsubscribe());
    });
  });
}

export const MACHINE_WORKER_RUNTIME = { workerHeartbeatInterval: 0 } as const;

let runtimeInstalled = false;

export function installDeviceWorkerRuntime(): void {
  if (runtimeInstalled) return;
  Runtime.install(MACHINE_WORKER_RUNTIME);
  runtimeInstalled = true;
}

export function startMachineWorker(options: DeviceWorkerOptions): Promise<DeviceWorker> {
  installDeviceWorkerRuntime();
  return startDeviceWorker(options);
}

export async function startDeviceWorker(options: DeviceWorkerOptions): Promise<DeviceWorker> {
  const connection = await connectTemporal({ address: options.address, tls: options.tls, auth: { bearer: options.token } }, 'worker');
  const taskQueue = deviceQueue(options.deviceId);
  const namespace = options.namespace ?? 'default';
  await untilTemporalSetUp(connection, namespace, options.say);

  const worker = await createWorker({
    connection,
    taskQueue,
    payloads: options.payloads,
    shutdownGraceTime: DRAIN_CEILING,
    namespace,
    activities: createDeviceActivities(options),
    deletingMarks: { unread: 'a machine reads no deletion marks: its work for a project being deleted is stopped by cancelling it' },
  });

  options.onReady?.(taskQueue);
  const failed = untilWorkerFailed(worker);
  return Object.assign(worker, { setToken: (token: string) => connection.setMetadata(bearerMetadata(token)), untilFailed: () => failed });
}
