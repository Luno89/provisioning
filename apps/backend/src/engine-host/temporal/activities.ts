import { stoppedOrHandedBack } from './worker-going-away.js';
import { failureOf, ignore } from '@koala/engine-core/failures';
import type { MachineSendRequest, MachineWork, MachineWorkRequest } from '../sandboxes/machine-work.js';
import type { StoredFilesActivities } from '../../files/index.js';
import type { BroughtBack } from '../sandboxes/workspace-documents.js';
import { ApplicationFailure } from '@temporalio/common';
import { Context } from '@temporalio/activity';
import { abandonedBy, type Task } from '../tools/tasks.js';
import {
  asContract,
  callModel,
  type EngineEndpoint,
  type Monitor,
  type EventBus,
} from '@koala/agent-engine';
import { UNRESOLVED_MODEL, type EffortTracker, type RunLimits, type RunLimitsArgs } from '../registries/effort.js';
import { machineChoice, machineChoiceId, toWireMessages, type MachineChoice, type RunEffort } from '@koala/agent-engine/procedure';
import { toolSchemas, type MachineClusterResult } from '@koala/engine-core';
import {
  type NodeCatalogue,
  type NodeImplementation,
  type NodeRequest,
} from '@koala/agent-engine/procedure';
import type {
  AdoptPlanArgs,
  MergeArgs,
  MergeRuntime,
  PublishArgs,
  RecordTracesArgs,
  ReleaseEnvironmentArgs,
  RemoteNodeRequest,
  RemoteNodeResult,
  CarriedNotice,
  ResolveAgentArgs,
  ResolvedAgentInfo,
  ResolveEnvironmentArgs,
  RunEnvironment,
  ToolCallArgs,
  ToolCallOutcome,
  ToolRuntime,
  ToolShownArgs,
  SettleClaimsArgs,
  ToolAllowedArgs, AutoModeArgs,
  ProcedureRunInput,
} from './contracts.js';
import { type HandoverArgs, type LifecycleEvent, type WorkflowFailedReport, type BenchIdleOutcome, type ConcludeWorkspaceArgs, type GroveRunArgs, groveRunId, runStamp, treeOfGroveRun } from './contracts.js';
import { HANDOVER_TOOL, handoverPrompt, type Handover } from '../../engine/lib/run-grants.js';
import type { RunCopies } from '../../engine/index.js';
import { registryFor } from '../registries/run-registry.js';
import { handOffProblem, type HandOffChecks } from '../tools/hand-offs.js';
import { HANDOVER_TOOLS } from '../tools/handover-tools-catalogue.js';
import type { ConversationWorkspaces } from '../sandboxes/conversation-workspaces.js';
import type { SavedDocuments } from '../sandboxes/workspace-documents.js';
import { DEFAULT_CHAT_AGENT } from '../../memory/lib/conclusions.js';
import { type TreeTypeChoice } from '../../extensions/grove/tools/grove-tools.js';
import type { TreeWorkspaces } from '../sandboxes/tree-workspaces.js';
import type { AdoptedRecords, PlanAdoption } from '../plan-adoption.js';
import { groveAgentOf, resolveTreeType } from '../../projects/lib/tree-types.js';

import type { AdoptedPlan, Tree, Branch, Leaf, ProjectDeletionChange } from '../../projects/index.js';
import type { AccountDeletionChange } from '../../accounts/index.js';
import type { AgentRegistry } from '../registries/registry.js';
import type { EnvironmentResolver } from '../sandboxes/environments.js';
import { platformCatalogue } from '../../extensions/installed.js';

export interface EndpointResolver {
  forAgent(input: { ownerId: string; agentSlug: string; modelId?: string | undefined; copy?: string | undefined }): Promise<{
    endpoint: EngineEndpoint;
    sampling?: Parameters<typeof callModel>[0]['sampling'];
    maxTokens: number;
  }>;
}

export interface StreamServices {
  registry: AgentRegistry;
  endpoints: EndpointResolver;
  bus: EventBus;
  streamMonitors?: ((request: NodeRequest) => Monitor[]) | undefined;
  streamNodes?: readonly NodeImplementation[] | undefined;
  runCancelled?: ((runId: string) => Promise<boolean>) | undefined;
  conclude?: ((event: LifecycleEvent) => Promise<void>) | undefined;
  benchIdle?: ((ownerId: string) => Promise<BenchIdleOutcome>) | undefined;
  post?: ((ownerId: string, notice: Readonly<Record<string, unknown>>) => Promise<void>) | undefined;
  asking?: ((ownerId: string, tool: string) => Promise<void>) | undefined;
  groveChanged?: ((ownerId: string) => void) | undefined;
  deletionChanged?: ((change: ProjectDeletionChange) => Promise<void>) | undefined;
  accountDeletionChanged?: ((change: AccountDeletionChange) => Promise<void>) | undefined;
  workflowFailed?: ((report: WorkflowFailedReport) => Promise<void>) | undefined;
  machineClusters?: MachineClusterRecords | undefined;
  storedFiles?: StoredFilesActivities | undefined;
}

export interface MachineClusterRecords {
  started(clusterId: string, result: MachineClusterResult): Promise<void>;
  stopped(clusterId: string): Promise<void>;
  gone(deploymentId: string): Promise<void>;
  idle(clusterId: string): Promise<boolean>;
}

const NO_STORED_FILES = 'this process keeps no stored files, so their work cannot run here';

function storedFilesOf(services: StreamServices): StoredFilesActivities {
  if (!services.storedFiles) throw ApplicationFailure.nonRetryable(NO_STORED_FILES, 'NoStoredFiles');
  return services.storedFiles;
}

const NO_MACHINE_CLUSTERS = 'this Koala keeps no machine clusters, so a machine\'s cluster cannot be recorded here';

function machineClustersOf(services: StreamServices): MachineClusterRecords {
  if (!services.machineClusters) throw ApplicationFailure.nonRetryable(NO_MACHINE_CLUSTERS, 'NoMachineClusters');
  return services.machineClusters;
}

const NO_ROOT_TO_TELL = 'this Koala has no root to tell how the removal of its owner stands; only a person\'s own Koala removes its owner for root';

const NO_DELETION_NOTICES ='this process tells nobody about a project\'s deletion, so where it stands cannot be told here';

function deletionChangedOf(services: StreamServices): (change: ProjectDeletionChange) => Promise<void> {
  if (!services.deletionChanged) throw ApplicationFailure.nonRetryable(NO_DELETION_NOTICES, 'NoDeletionNotices');
  return services.deletionChanged;
}

export interface TraceRecorder {
  record(args: RecordTracesArgs): Promise<void>;
}

export interface EngineServices extends StreamServices {
  tools: ToolRuntime;
  merges: MergeRuntime;
  grants: HandOffChecks['grants'];
  copies: Pick<RunCopies, 'take' | 'keepForRun'>;
  environments: EnvironmentResolver;
  hostNodes?: readonly NodeImplementation[] | undefined;
  traces?: TraceRecorder | undefined;
  effort?: EffortTracker | undefined;
  tasks?: { list(ownerId: string): Promise<Task[]>; save(task: Task): Promise<void> } | undefined;
  allowedTools?: ((ownerId: string, conversationId: string) => Promise<readonly string[]>) | undefined;
  autoMode?: ((args: AutoModeArgs) => Promise<boolean>) | undefined;
  treeModel?: ((ownerId: string, turnId: string, agentSlug: string) => Promise<{ modelId?: string | undefined } | undefined>) | undefined;
  machineProblem?: ((ownerId: string, choice: MachineChoice) => Promise<string | undefined>) | undefined;
  grove?: GroveStores | undefined;
  treeWorkspaces?: TreeWorkspaces | undefined;
  machineWork?: MachineWork | undefined;
  machineName?: ((ownerId: string, deviceId: string) => Promise<string | undefined>) | undefined;
  conversationWorkspaces?: Pick<ConversationWorkspaces, 'conclude'> | undefined;
  conversationAgent?: ((ownerId: string, conversationId: string) => Promise<string | undefined>) | undefined;
  planAdoption?: PlanAdoption | undefined;
  grantFor?: ((ownerId: string, runId: string) => Promise<string>) | undefined;
  neverStarted?: ((runId: string) => Promise<void>) | undefined;
  plans?: { list(ownerId: string): Promise<import('../../projects/index.js').PlanProposal[]> } | undefined;
}

export interface GroveStores {
  trees: { list(): Promise<Tree[]> };
  branches: { list(): Promise<Branch[]> };
  leaves: { list(): Promise<Leaf[]>; save?(leaf: Leaf): Promise<void> };
  tasks: { list(): Promise<Task[]> };
  treeTypes?: ((ownerId: string) => Promise<TreeTypeChoice[]>) | undefined;
}

export interface StreamActivities extends StoredFilesActivities {
  EnginePublishActivity(args: PublishArgs): Promise<void>;
  EngineStreamNodeActivity(request: RemoteNodeRequest): Promise<RemoteNodeResult>;
  EngineLifecycleActivity(event: LifecycleEvent): Promise<void>;
  EngineBenchIdleActivity(args: { ownerId: string }): Promise<BenchIdleOutcome>;
  EngineGroveChangedActivity(args: { ownerId: string }): Promise<void>;
  ProjectDeletionChangedActivity(change: ProjectDeletionChange): Promise<void>;
  AccountDeletionChangedActivity(change: AccountDeletionChange): Promise<void>;
  EngineWorkflowFailedActivity(report: WorkflowFailedReport): Promise<void>;
  EngineMachineClusterStartedActivity(args: { clusterId: string; result: MachineClusterResult }): Promise<void>;
  EngineMachineClusterStoppedActivity(args: { clusterId: string }): Promise<void>;
  EngineMachineClusterIdleActivity(args: { clusterId: string; leaving?: string | undefined }): Promise<boolean>;
}

export const NODE_HEARTBEAT_MS = 1_000;

const lifecycleSaid = (event: LifecycleEvent): string =>
  event.kind === 'conversation-quiet' ? `that conversation ${event.conversationId} went quiet` : `that run ${event.runId} ${event.kind === 'run-started' ? 'started' : 'ended'}`;

function currentActivity(): Context | undefined {
  try {
    return Context.current();
  } catch {
    return undefined;
  }
}

export const CANCEL_POLL_MS = 3_000;

export function createNodeRunner(
  implementations: readonly NodeImplementation[],
  bus: EventBus | undefined,
  options: { catalogue?: NodeCatalogue | undefined; runCancelled?: ((runId: string) => Promise<boolean>) | undefined; carryNotices?: boolean | undefined } = {},
): (request: RemoteNodeRequest) => Promise<RemoteNodeResult> {
  const catalogue = options.catalogue ?? platformCatalogue();
  const byKind = new Map(implementations.map((implementation) => [implementation.kind, implementation]));

  return async (request) => {
    const implementation = byKind.get(request.node.kind);
    const definition = catalogue.get(request.node.kind);
    if (!implementation || !definition) {
      throw new Error(`this worker cannot run a "${request.node.kind}" node`);
    }

    const context = currentActivity();
    const stop = new AbortController();
    const handedBack = stoppedOrHandedBack(context?.cancellationSignal, stop, 'the run was cancelled', `the node ${request.node.id}`);
    if (request.stoppedBecause) stop.abort(request.stoppedBecause);
    const runId = request.run.identity.runId;
    const watching = options.runCancelled && !request.hearsStops
      ? setInterval(() => {
        void options.runCancelled!(runId).then((cancelled) => { if (cancelled) stop.abort('the run was cancelled'); }, ignore('Temporal not answering is shown as its dependency state; whether the run was stopped is asked again on the next poll'));
      }, CANCEL_POLL_MS)
      : undefined;
    const notices: CarriedNotice[] = [];
    const full: NodeRequest = {
      node: request.node,
      origin: request.origin,
      definition,
      inputs: request.inputs,
      ...(request.previous ? { previous: request.previous } : {}),
      execution: request.execution,
      run: {
        ...request.run,
        signal: stop.signal,
        emit: (event) => {
          const said = event as { type: string; level?: 'info' | 'warn'; message?: string; nodeId?: string; post?: Readonly<Record<string, unknown>> };
          if (options.carryNotices && said.type === 'notice' && said.message) notices.push({ level: said.level ?? 'info', message: said.message, ...(said.nodeId ? { nodeId: said.nodeId } : {}), ...(said.post ? { post: said.post } : {}) });
          bus?.emit({ ...event, runId: request.run.identity.runId, at: new Date().toISOString(), ownerId: request.run.launch.ownerId, turnId: request.run.launch.turnId ?? request.run.identity.runId } as never);
        },
      },
    };

    const beating = context ? setInterval(() => context.heartbeat(), NODE_HEARTBEAT_MS) : undefined;
    try {
      const result = await Promise.race([implementation.run(full), handedBack]) as RemoteNodeResult;
      return notices.length > 0 ? { ...result, notices } : result;
    } finally {
      if (beating) clearInterval(beating);
      if (watching) clearInterval(watching);
    }
  };
}

export interface EngineActivities extends StreamActivities {
  EngineResolveEnvironmentActivity(args: ResolveEnvironmentArgs): Promise<RunEnvironment>;
  EngineReleaseEnvironmentActivity(args: ReleaseEnvironmentArgs): Promise<void>;
  EngineResolveAgentActivity(args: ResolveAgentArgs): Promise<ResolvedAgentInfo>;
  EngineToolActivity(args: ToolCallArgs): Promise<ToolCallOutcome>;
  EngineToolCheckActivity(args: ToolCallArgs): Promise<ToolCallOutcome | undefined>;
  EngineToolShownActivity(args: ToolShownArgs): Promise<ToolCallOutcome>;
  EngineMergeActivity(args: MergeArgs): Promise<Record<string, unknown>>;
  GroveRunInputActivity(args: GroveRunArgs): Promise<ProcedureRunInput>;
  GroveRunNeverStartedActivity(args: { runId: string }): Promise<void>;
  ConcludeWorkspaceActivity(args: ConcludeWorkspaceArgs): Promise<SavedDocuments>;
  PlanAdoptProjectActivity(args: AdoptPlanArgs): Promise<string | null>;
  PlanAdoptStopActivity(args: AdoptPlanArgs): Promise<string[]>;
  PlanAdoptRecordsActivity(args: AdoptPlanArgs): Promise<AdoptedRecords>;
  PlanAdoptDocumentsActivity(args: AdoptPlanArgs & { records: AdoptedRecords }): Promise<string | null>;
  PlanAdoptSettleActivity(args: AdoptPlanArgs & { status: 'adopted' | 'failed'; adopted?: AdoptedPlan | undefined; reason?: string | undefined }): Promise<void>;
  EngineNodeActivity(request: RemoteNodeRequest): Promise<RemoteNodeResult>;
  EngineRecordTracesActivity(args: RecordTracesArgs): Promise<void>;
  EngineRunLimitsActivity(args: RunLimitsArgs): Promise<RunLimits>;
  EngineRecordEffortActivity(effort: RunEffort): Promise<void>;
  EngineSettleClaimsActivity(args: SettleClaimsArgs): Promise<string[]>;
  EngineToolAllowedActivity(args: ToolAllowedArgs): Promise<boolean>;
  EngineAutoModeActivity(args: AutoModeArgs): Promise<boolean>;
  EngineMachineSendActivity(args: MachineSendRequest): Promise<{ repo: string; folder: string; commit: string }>;
  EngineMachineTakeActivity(args: MachineWorkRequest & { message?: string | undefined }): Promise<BroughtBack>;
  EngineMachineKeepActivity(args: MachineWorkRequest): Promise<{ kept: true; commit: string } | { kept: false; why: string }>;
  EngineMachineDropActivity(args: MachineWorkRequest): Promise<void>;
  EngineMachineNameActivity(args: { ownerId: string; deviceId: string }): Promise<string | null>;
  EngineHandoverActivity(args: HandoverArgs): Promise<Handover>;
}

export function createEngineActivities(services: EngineServices): EngineActivities {
  const adoption = (): PlanAdoption => {
    if (!services.planAdoption) throw new Error('plan adoption is not wired, so an approved plan cannot be built');
    return services.planAdoption;
  };

  return {
    ...createStreamActivities(services),

    async EngineResolveEnvironmentActivity(args: ResolveEnvironmentArgs): Promise<RunEnvironment> {
      return services.environments.describe(args.ticket);
    },

    async EngineReleaseEnvironmentActivity(args: ReleaseEnvironmentArgs): Promise<void> {
      await services.environments.release(args.ticket.runId);
    },

    async EngineResolveAgentActivity(args: ResolveAgentArgs): Promise<ResolvedAgentInfo> {
      const startsStory = args.handedBy?.depth === 0 && treeOfGroveRun(args.handedBy.runId) !== undefined;
      const handed = startsStory ? undefined : args.handedBy?.copy;
      const registry = await registryFor(services.registry, { ownerId: args.ownerId, copy: handed });
      const treeModel = async (agentSlug: string) => (args.turnId ? services.treeModel?.(args.ownerId, args.turnId, agentSlug) : undefined);
      const tree = registry.copied ? registry.copied.treeModelOf(args.agentSlug) : await treeModel(args.agentSlug);
      const asked = await registry.runnable(args.ownerId, args.agentSlug, undefined, { modelId: tree ? tree.modelId : args.modelId });
      const runnable = !tree && args.handedDown && asked?.machine && !asked.inPlace
        ? await registry.runnable(args.ownerId, args.agentSlug)
        : asked;
      const refused = args.handedBy && (runnable || handed) ? await handOffProblem({ registry: services.registry, grants: services.grants }, args.handedBy, args.agentSlug) : undefined;
      if (refused) return { found: false, refused, callableAgents: [] };
      if (!runnable) return { found: false, callableAgents: [] };
      if (runnable.machine) {
        const problem = services.machineProblem ? await services.machineProblem(args.ownerId, runnable.machine) : 'this worker cannot reach people\'s machines';
        if (problem) throw ApplicationFailure.nonRetryable(`This run cannot go to that machine: ${problem}.`, 'MachineUnavailable');
      }

      const callable = await registry.callable(args.ownerId, args.agentSlug);
      const conversationId = args.handedBy?.conversationId;
      const taken = handed
        ? { copy: handed, contentNames: registry.copied?.contentNames(args.agentSlug, runnable.asSaved.id), procedure: runnable.procedure }
        : await services.copies.take({ ownerId: args.ownerId, registry: services.registry, runnable, treeModel, ...(conversationId ? { conversationId } : {}) });
      if (args.forRun) await services.copies.keepForRun({ runId: args.forRun, ownerId: args.ownerId, copy: taken.copy, agentSlug: args.agentSlug, procedureId: taken.procedure.id });

      return {
        found: true,
        tools: runnable.agent.tools,
        procedure: taken.procedure,
        contentNames: taken.contentNames,
        copy: taken.copy,
        callableAgents: callable.map((agent) => agent.slug),
        ...(runnable.machine ? { machine: machineChoiceId(runnable.machine) } : {}),
        ...(runnable.inPlace ? { inPlace: true } : {}),
        ...(tree ? { tree } : {}),
      };
    },

    async EngineToolActivity(args: ToolCallArgs): Promise<ToolCallOutcome> {
      const context = currentActivity();
      const stop = new AbortController();
      const handedBack = stoppedOrHandedBack(context?.cancellationSignal, stop, 'the run was stopped', `the tool ${args.name}`);
      if (args.stoppedBecause) stop.abort(args.stoppedBecause);
      const watching = services.runCancelled && !args.hearsStops
        ? setInterval(() => {
          void services.runCancelled!(args.ticket.runId).then((cancelled) => { if (cancelled) stop.abort('the run was stopped'); }, ignore('Temporal not answering is shown as its dependency state; whether the run was stopped is asked again on the next poll'));
        }, CANCEL_POLL_MS)
        : undefined;
      const beating = context ? setInterval(() => context.heartbeat(), NODE_HEARTBEAT_MS) : undefined;
      try {
        return await Promise.race([services.tools.run(args, context?.info.attempt ?? 1, stop.signal), handedBack]);
      } finally {
        if (beating) clearInterval(beating);
        if (watching) clearInterval(watching);
      }
    },

    async EngineToolCheckActivity(args: ToolCallArgs): Promise<ToolCallOutcome | undefined> {
      return services.tools.check(args);
    },

    async EngineToolShownActivity({ args, outcome }: ToolShownArgs): Promise<ToolCallOutcome> {
      return services.tools.shown(args, outcome);
    },

    async EngineMergeActivity(args: MergeArgs): Promise<Record<string, unknown>> {
      return services.merges.run(args);
    },

    async GroveRunInputActivity(args) {
      const tree = (await services.grove?.trees.list() ?? []).find((entry) => entry.id === args.treeId && entry.ownerId === args.ownerId);
      if (!tree) throw ApplicationFailure.nonRetryable(`there is no tree "${args.treeId}" to run`, 'GroveTreeMissing');
      const treeTypes = services.grove?.treeTypes;
      const type = treeTypes ? await resolveTreeType({ getTreeTypes: async () => treeTypes(args.ownerId) }, args.ownerId, tree.type) : undefined;
      const agentSlug = groveAgentOf(type);
      const runnable = await services.registry.runnable(args.ownerId, agentSlug);
      if (!runnable) throw ApplicationFailure.nonRetryable(`there is no agent called "${agentSlug}" to grow this tree`, 'GroveAgentMissing');
      if (!services.grantFor) throw ApplicationFailure.nonRetryable('this worker issues no run grants, so it cannot grow a tree', 'RunGrantsMissing');
      const runId = groveRunId(args.treeId, runStamp(args.at));
      const { copy, contentNames, procedure } = await services.copies.take({ ownerId: args.ownerId, registry: services.registry, runnable });
      await services.copies.keepForRun({ runId, ownerId: args.ownerId, copy, agentSlug, procedureId: procedure.id });
      return {
        ticket: { runId, depth: 0, ownerId: args.ownerId, grantId: await services.grantFor(args.ownerId, runId), agentSlug, trigger: 'user', copy },
        procedure,
        contentNames,
        inputs: { treeId: args.treeId, message: 'Grow the tree.' },
      };
    },

    async GroveRunNeverStartedActivity({ runId }) {
      if (!services.neverStarted) throw ApplicationFailure.nonRetryable('this worker issues no run grants, so it has none to end', 'RunGrantsMissing');
      await services.neverStarted(runId);
    },

    async ConcludeWorkspaceActivity({ ownerId, workspace }) {
      if (workspace.kind === 'tree') {
        if (!services.treeWorkspaces) throw new Error('tree workspaces are not wired, so a tree\'s workspace cannot be concluded');
        return services.treeWorkspaces.release(workspace.id, ownerId);
      }
      if (!services.conversationWorkspaces) return { saved: false, why: 'this server keeps no conversation workspaces' };
      const agentSlug = (await services.conversationAgent?.(ownerId, workspace.id)) ?? DEFAULT_CHAT_AGENT;
      return services.conversationWorkspaces.conclude({ conversationId: workspace.id, ownerId, agentSlug });
    },

    async PlanAdoptProjectActivity(args) {
      return (await adoption().project(args.ownerId, args.proposalId)) ?? null;
    },

    async PlanAdoptStopActivity(args) {
      return adoption().stop(args.ownerId, args.proposalId);
    },

    async PlanAdoptRecordsActivity(args) {
      return adoption().records(args.ownerId, args.proposalId);
    },

    async PlanAdoptDocumentsActivity(args) {
      return adoption().documents(args.ownerId, args.proposalId, args.records);
    },

    async PlanAdoptSettleActivity(args) {
      await adoption().settle(args.ownerId, args.proposalId, {
        status: args.status,
        ...(args.adopted ? { adopted: args.adopted } : {}),
        ...(args.reason ? { reason: args.reason } : {}),
      });
    },

    EngineNodeActivity: createNodeRunner(services.hostNodes ?? [], services.bus, { runCancelled: services.runCancelled, carryNotices: true }),

    async EngineRecordTracesActivity(args: RecordTracesArgs): Promise<void> {
      await services.traces?.record(args);
    },

    async EngineRunLimitsActivity(args: RunLimitsArgs): Promise<RunLimits> {
      if (!services.effort) return { modelKey: UNRESOLVED_MODEL, modelLabel: 'no model', limits: { ...args.procedure.budget } };
      return services.effort.limits(args);
    },

    async EngineRecordEffortActivity(effort: RunEffort): Promise<void> {
      await services.effort?.record(effort);
    },

    async EngineToolAllowedActivity(args: ToolAllowedArgs): Promise<boolean> {
      if (!services.allowedTools) return false;
      return (await services.allowedTools(args.ownerId, args.conversationId)).includes(args.tool);
    },

    async EngineMachineNameActivity({ ownerId, deviceId }) {
      return (await services.machineName?.(ownerId, deviceId)) ?? null;
    },

    async EngineHandoverActivity({ ticket, ask, because, steps, environment }): Promise<Handover> {
      if (ticket.modelId && machineChoice(ticket.modelId)) return { failed: 'it ran on an agent on a machine, which cannot be asked for a note once its access is gone' };
      const prompt = handoverPrompt(because, ask, steps);
      let note: string;
      try {
        const resolved = await services.endpoints.forAgent({ ownerId: ticket.ownerId, agentSlug: ticket.agentSlug, ...(ticket.modelId ? { modelId: ticket.modelId } : {}), ...(ticket.copy ? { copy: ticket.copy } : {}) });
        const reply = await callModel({
          endpoint: resolved.endpoint,
          messages: toWireMessages(prompt.system, [{ role: 'user', content: prompt.user }]),
          tools: toolSchemas(HANDOVER_TOOLS.map(asContract)),
          maxTokens: resolved.maxTokens,
          ...(resolved.sampling ? { sampling: resolved.sampling } : {}),
        });
        const called = reply.toolCalls.find((call) => call.name === HANDOVER_TOOL);
        const given = called ? (() => { try { return (JSON.parse(called.arguments || '{}') as { note?: unknown }).note; } catch { return undefined; } })() : reply.content;
        note = typeof given === 'string' ? given.trim() : '';
      } catch (err) {
        return { failed: `its model did not answer: ${(err as Error).message}` };
      }
      if (!note) return { failed: 'its model answered without a note' };
      const kept = await services.tools.run({
        ticket,
        nodeId: 'handover',
        name: HANDOVER_TOOL,
        arguments: JSON.stringify({ note, because }),
        granted: [HANDOVER_TOOL],
        ...(environment ? { environment } : {}),
      });
      if (!kept.ok) return { note, failed: kept.content ?? kept.digest };
      const file = kept.artifacts?.find((artifact) => artifact.kind === 'file');
      const path = file && 'path' in file ? file.path : undefined;
      return { note, ...(path ? { path } : {}) };
    },

    async EngineMachineSendActivity({ start, ...args }) {
      if (!services.machineWork) throw ApplicationFailure.nonRetryable('this engine worker cannot send a workspace\'s work to a machine', 'MachineWorkMissing');
      if (start) await (await services.environments.forRun(start))?.exec({ command: 'true' });
      return services.machineWork.send(args);
    },

    async EngineMachineTakeActivity(args) {
      if (!services.machineWork) throw ApplicationFailure.nonRetryable('this engine worker cannot bring a machine\'s work into a workspace', 'MachineWorkMissing');
      return services.machineWork.take(args);
    },

    async EngineMachineKeepActivity(args) {
      if (!services.machineWork) throw ApplicationFailure.nonRetryable('this engine worker cannot bring a machine\'s work into a workspace', 'MachineWorkMissing');
      return services.machineWork.keep(args);
    },

    async EngineMachineDropActivity(args) {
      await services.machineWork?.drop(args);
    },

    async EngineAutoModeActivity(args: AutoModeArgs): Promise<boolean> {
      return services.autoMode ? services.autoMode(args) : false;
    },

    async EngineSettleClaimsActivity(args: SettleClaimsArgs): Promise<string[]> {
      if (!services.tasks) return [];
      const ending = args.reason ? `${args.outcome} — ${args.reason}` : args.outcome;
      const abandoned = abandonedBy(await services.tasks.list(args.ownerId), args.runId, args.outcome, ending, new Date().toISOString());
      for (const task of abandoned) await services.tasks.save(task);
      return abandoned.map((task) => task.id);
    },
  };
}

export function createStreamActivities(services: StreamServices): StreamActivities {
  return {
    async EnginePublishActivity(args: PublishArgs): Promise<void> {
      for (const event of args.events) services.bus.emit({ ...event, ...(args.ownerId ? { ownerId: args.ownerId } : {}), ...(args.turnId ? { turnId: args.turnId } : {}) } as never);
      if (!args.ownerId) return;
      for (const event of args.events) {
        const { post: posted, callId, tool } = event as { type: string; post?: Readonly<Record<string, unknown>>; callId?: unknown; tool?: unknown };
        if (event.type === 'notice' && posted && services.post) await services.post(args.ownerId, posted);
        if (event.type === 'notice' && typeof callId === 'string' && typeof tool === 'string' && services.asking) {
          await services.asking(args.ownerId, tool).catch((err: unknown) => {
            console.warn(`[engine] the run asking before ${tool} is shown in Koala, but ${args.ownerId}'s devices were not told: ${(err as Error).message}`);
          });
        }
      }
    },

    EngineStreamNodeActivity: createNodeRunner(services.streamNodes ?? [], services.bus, { runCancelled: services.runCancelled }),

    async EngineLifecycleActivity(event: LifecycleEvent): Promise<void> {
      try {
        await services.conclude?.(event);
      } catch (err) {
        const failure = failureOf(err);
        if (failure.kind === 'final') throw ApplicationFailure.nonRetryable(`the backend refused to hear ${lifecycleSaid(event)}: ${failure.reason}`, 'LifecycleRefused');
        throw err;
      }
    },

    async EngineBenchIdleActivity({ ownerId }: { ownerId: string }): Promise<BenchIdleOutcome> {
      return (await services.benchIdle?.(ownerId)) ?? 'nothing';
    },

    async EngineWorkflowFailedActivity(report: WorkflowFailedReport): Promise<void> {
      await services.workflowFailed?.(report);
    },

    async EngineGroveChangedActivity({ ownerId }: { ownerId: string }): Promise<void> {
      services.groveChanged?.(ownerId);
    },

    async ProjectDeletionChangedActivity(change: ProjectDeletionChange): Promise<void> {
      await deletionChangedOf(services)(change);
    },

    async AccountDeletionChangedActivity(change: AccountDeletionChange): Promise<void> {
      if (!services.accountDeletionChanged) throw ApplicationFailure.nonRetryable(NO_ROOT_TO_TELL, 'NoRootToTell');
      await services.accountDeletionChanged(change);
    },

    async EngineMachineClusterStartedActivity({ clusterId, result }: { clusterId: string; result: MachineClusterResult }): Promise<void> {
      await machineClustersOf(services).started(clusterId, result);
    },

    async EngineMachineClusterStoppedActivity({ clusterId }: { clusterId: string }): Promise<void> {
      await machineClustersOf(services).stopped(clusterId);
    },

    async EngineMachineClusterIdleActivity({ clusterId, leaving }: { clusterId: string; leaving?: string | undefined }): Promise<boolean> {
      const clusters = machineClustersOf(services);
      if (leaving) await clusters.gone(leaving);
      return clusters.idle(clusterId);
    },

    StoredFilesCommitActivity: (args) => storedFilesOf(services).StoredFilesCommitActivity(args),
    StoredFilesForgetActivity: (args) => storedFilesOf(services).StoredFilesForgetActivity(args),
    StoredFilesRemoveBytesActivity: (args) => storedFilesOf(services).StoredFilesRemoveBytesActivity(args),
    StoredFilesSweepActivity: () => storedFilesOf(services).StoredFilesSweepActivity(),
  };
}
