import type { Handover, RevokedBecause, RunContentNames } from '../../engine/index.js';
import type { ModelReach } from '@koala/harness-types';
import type {
  EngineEvent,
  RunOutcome,
  EgressMode,
  RunWorkspace,
  RunBudget,
  RunIdentity,
} from '@koala/agent-engine';
import type { EnvironmentSpec } from '@koala/engine-core';
import type {
  Artifact,
  EnvironmentValue,
  NodeTrace,
  PlacedNode,
  Procedure,
  RunStep,
  RunCheckpoint,
  RunContext,
  RunLaunch,
  StepResult,
  ToolRunRequest,
  ValueResult,
} from '@koala/agent-engine/procedure';
import { ApplicationFailure } from '@temporalio/common';
import type { SamplingConfig } from '@koala/harness-types';
import { QUEUES } from '../../platform/lib/work-places.js';

export interface RunTicket {
  runId: string;
  parentRunId?: string | undefined;
  parentCallId?: string | undefined;
  turnId?: string | undefined;
  depth: number;
  ownerId: string;
  grantId: string;
  agentSlug: string;
  conversationId?: string | undefined;
  projectId?: string | undefined;
  keptTo?: string | undefined;
  trigger: RunIdentity['trigger'];
  modelId?: string | undefined;
  inPlace?: boolean | undefined;
  modelReach?: ModelReach | undefined;
  sampling?: SamplingConfig | undefined;
  copy?: string | undefined;
}

export type RunPlace = Omit<RunTicket, 'grantId'>;

export interface ToolCallArgs {
  ticket: RunTicket;
  nodeId: string;
  name: string;
  arguments: string;
  callId?: string | undefined;
  environment?: EnvironmentHandleRef | undefined;
  granted?: string[] | undefined;
  hearsStops?: boolean | undefined;
  stoppedBecause?: string | undefined;
  approved?: boolean | undefined;
}

export interface EnvironmentHandleRef {
  id: string;
  spec: EnvironmentSpec;
  workspace?: RunWorkspace | undefined;
  scope?: { deviceId?: string | undefined; path?: string | undefined; worktree?: string | undefined } | undefined;
}

export interface ToolCallOutcome {
  ok: boolean;
  digest: string;
  content?: string | undefined;
  declined?: boolean;
  artifacts?: Artifact[] | undefined;
  asks?: boolean | undefined;
}

export interface MergeArgs {
  ticket: RunTicket;
  nodeId: string;
  strategy?: string | undefined;
  children: { runId: string; agentId: string; outcome: RunOutcome; outputs: Record<string, unknown> }[];
}

export type LifecycleEvent =
  | { kind: 'run-started'; ownerId: string; runId: string; agentSlug: string; depth: number; conversationId?: string | undefined }
  | {
    kind: 'run-ended';
    ownerId: string;
    runId: string;
    agentSlug: string;
    outcome: string;
    reason?: string | undefined;
    ask: string;
    depth: number;
    conversationId?: string | undefined;
    leafId?: string | undefined;
    stoppedBy?: string | undefined;
    revokedBecause?: RevokedBecause | undefined;
    handover?: Handover | undefined;
  }
  | { kind: 'conversation-quiet'; ownerId: string; conversationId: string };

export interface HandoverArgs {
  ticket: RunTicket;
  ask: string;
  because: RevokedBecause;
  steps: { name: string; ok?: boolean | undefined; digest?: string | undefined }[];
  environment?: EnvironmentHandleRef | undefined;
}

export {
  BENCH_IDLE_WORKFLOW, CONCLUDE_WORKSPACE_WORKFLOW, CONVERSATION_CONCLUSION_WORKFLOW, benchIdleId, concludeWorkspaceId, conversationConclusionId,
  type ConcludedWorkspace,
} from '../../platform/lib/workflow-ids.js';
import type { ConcludedWorkspace } from '../../platform/index.js';

export interface ConcludeWorkspaceArgs {
  ownerId: string;
  workspace: ConcludedWorkspace;
}

export type BenchIdleOutcome = 'started' | 'busy' | 'nothing';

export interface PublishArgs {
  ownerId?: string | undefined;
  turnId?: string | undefined;
  events: EngineEvent[];
}

export interface AcquireEnvironmentArgs {
  ticket: RunTicket;
  spec: EnvironmentSpec;
  scope?: EnvironmentHandleRef['scope'] | undefined;
}

export interface ReleaseEnvironmentArgs {
  ticket: RunTicket;
  environmentId: string;
}

export interface AgentRunArgs {
  ticket: RunTicket;
  inputs: Record<string, unknown>;
  budget?: RunBudget | undefined;
}

export interface AgentRunOutcome {
  runId: string;
  agentId: string;
  outcome: RunOutcome;
  reason?: string | undefined;
  outputs: Record<string, unknown>;
  artifacts?: Artifact[] | undefined;
  steps?: RunStep[] | undefined;
}

export type RunEnvironment =
  | { kind: 'none'; egress: boolean; bases?: string[] | undefined }
  | {
    kind: 'sandbox';
    id: string;
    workspace: RunWorkspace;
    capabilities: EnvironmentSpec;
  }
  | {
    kind: 'machine';
    deviceId: string;
    deviceName: string;
    path?: string | undefined;
    egressMode: EgressMode;
  };

export interface ResolveEnvironmentArgs {
  ticket: RunTicket;
}

export const deviceQueue = (deviceId: string): string => `device-${deviceId}`;

export interface GroveRunArgs {
  treeId: string;
  ownerId: string;
  at?: number | undefined;
}

export interface ResolveAgentArgs {
  ownerId: string;
  agentSlug: string;
  modelId?: string | undefined;
  handedDown?: boolean | undefined;
  turnId?: string | undefined;
  handedBy?: RunTicket | undefined;
  forRun?: string | undefined;
}

export interface ResolvedAgentInfo {
  found: boolean;
  refused?: string | undefined;
  tools?: string[] | undefined;
  procedure?: Procedure | undefined;
  contentNames?: RunContentNames | undefined;
  copy?: string | undefined;
  callableAgents: string[];
  machine?: string | undefined;
  inPlace?: boolean | undefined;
  tree?: { modelId?: string | undefined } | undefined;
}

export interface ToolRuntime {
  run(args: ToolCallArgs, attempt?: number, signal?: AbortSignal): Promise<ToolCallOutcome>;
  check(args: ToolCallArgs): Promise<ToolCallOutcome | undefined>;
  shown(args: ToolCallArgs, outcome: ToolCallOutcome): Promise<ToolCallOutcome>;
}

export interface ToolShownArgs {
  args: ToolCallArgs;
  outcome: ToolCallOutcome;
}

export interface MergeRuntime {
  run(args: MergeArgs): Promise<Record<string, unknown>>;
}

export const DEFAULT_ENGINE_TASK_QUEUE = QUEUES.engine;

export {
  RUN_ABOUT_MEMO, RUN_AGENT_MEMO, RUN_CONVERSATION_MEMO, RUN_ID_MEMO, adoptionWorkflowId, groveRunId, groveRunWorkflowId, runStamp, treeOfGroveRun, workflowOfRun,
} from '../../platform/lib/workflow-ids.js';

export const DEFAULT_STREAM_TASK_QUEUE = QUEUES.stream;
export const GROVE_CHANGED_PATCH = 'grove-changed';

export const FAILURES_REPORTED_PATCH = 'failures-reported';

export interface WorkflowFailedReport {
  workflowId: string;
  temporalRunId: string;
  type: string;
  ownerId?: string | undefined;
  parent?: string | undefined;
  startedAt: string;
  failedAt: string;
  memo?: Record<string, unknown> | undefined;
  message?: string | undefined;
  cause?: string | undefined;
}

export type TerminalOutcome = RunOutcome;

export interface ProcedureRunInput {
  ticket: RunTicket;
  procedure: Procedure;
  contentNames?: RunContentNames | undefined;
  inputs: Record<string, unknown>;
  projectId?: string | undefined;
  environment?: EnvironmentValue | undefined;
  continueAfterEvents?: number | undefined;
  continued?: RunContinuation | undefined;
}

export interface RunContinuation {
  checkpoint: RunCheckpoint;
  limits: { modelKey: string; modelLabel: string; limits: RunBudget };
  children: number;
  produced?: Artifact[] | undefined;
  steps?: RunStep[] | undefined;
  approvedForRun: boolean;
  approvals: [string, boolean][];
  answers: [string, unknown][];
  segment: number;
}

export interface AdoptPlanArgs {
  ownerId: string;
  proposalId: string;
}

export interface AdoptPlanResult {
  proposalId: string;
  status: 'adopted' | 'failed';
  treeId?: string | undefined;
  commit?: string | undefined;
  reason?: string | undefined;
  growing?: { started: true } | { started: false; reason: string } | undefined;
}

export interface GroveRunResult {
  treeId: string;
  outcome: 'quiet' | 'stopped';
  awaitingReview: string[];
  awaitingApproval?: string[] | undefined;
}

export interface RemoteNodeRequest {
  node: PlacedNode;
  origin: string;
  inputs: Record<string, unknown>;
  previous?: Record<string, unknown> | undefined;
  execution: number;
  run: Pick<RunContext, 'identity' | 'launch' | 'inputs' | 'counters' | 'budget' | 'cleaningUp' | 'ending' | 'handles'>;
  hearsStops?: boolean | undefined;
  stoppedBecause?: string | undefined;
}

export interface CarriedNotice {
  level: 'info' | 'warn';
  message: string;
  nodeId?: string | undefined;
  post?: Readonly<Record<string, unknown>> | undefined;
}

export type RemoteNodeResult = (StepResult | ValueResult) & { notices?: CarriedNotice[] | undefined };

export interface RecordTracesArgs {
  ownerId: string;
  runId: string;
  agentSlug: string;
  procedureId: string;
  procedureVersion: string;
  procedureContentName?: string | undefined;
  agentContentName?: string | undefined;
  copyContentName?: string | undefined;
  traces: NodeTrace[];
}

const grantOf = (run: Pick<RunContext, 'identity' | 'launch'>): string => {
  if (!run.launch.grantId) throw ApplicationFailure.nonRetryable(`run ${run.identity.runId} holds no grant, so it can make no call`, 'RunHoldsNoGrant');
  return run.launch.grantId;
};

export const ticketFor = (run: Pick<RunContext, 'identity' | 'launch'>): RunTicket => ({
  runId: run.identity.runId,
  ...(run.identity.parentRunId ? { parentRunId: run.identity.parentRunId } : {}),
  ...(run.identity.parentCallId ? { parentCallId: run.identity.parentCallId } : {}),
  depth: run.identity.depth,
  ownerId: run.launch.ownerId,
  grantId: grantOf(run),
  ...(run.launch.turnId && run.launch.turnId !== run.identity.runId ? { turnId: run.launch.turnId } : {}),
  agentSlug: run.identity.agentId,
  ...(run.launch.conversationId ? { conversationId: run.launch.conversationId } : {}),
  ...(run.launch.projectId ? { projectId: run.launch.projectId } : {}),
  ...(run.launch.keptTo ? { keptTo: run.launch.keptTo } : {}),
  trigger: run.identity.trigger,
  ...(run.launch.modelId ? { modelId: run.launch.modelId } : {}),
  ...(run.launch.inPlace ? { inPlace: true } : {}),
  ...(run.launch.sampling ? { sampling: run.launch.sampling } : {}),
  ...(run.launch.copy ? { copy: run.launch.copy } : {}),
});

export const turnOf = (ticket: Pick<RunTicket, 'runId' | 'turnId'>): string => ticket.turnId ?? ticket.runId;

export const launchFor = (ticket: RunTicket, projectId?: string): RunLaunch => ({
  ownerId: ticket.ownerId,
  grantId: ticket.grantId,
  turnId: turnOf(ticket),
  ...((projectId ?? ticket.projectId) ? { projectId: projectId ?? ticket.projectId } : {}),
  ...(ticket.keptTo ? { keptTo: ticket.keptTo } : {}),
  ...(ticket.conversationId ? { conversationId: ticket.conversationId } : {}),
  ...(ticket.modelId ? { modelId: ticket.modelId } : {}),
  ...(ticket.inPlace ? { inPlace: true } : {}),
  ...(ticket.sampling ? { sampling: ticket.sampling } : {}),
  ...(ticket.copy ? { copy: ticket.copy } : {}),
});

export function handleFor(environment: EnvironmentValue | undefined): EnvironmentHandleRef | undefined {
  if (!environment) return undefined;
  if (environment.kind === 'sandbox') {
    return {
      id: environment.id,
      spec: environment.capabilities,
      workspace: environment.workspace,
      ...(environment.worktree ? { scope: { worktree: environment.worktree } } : {}),
    };
  }
  if (environment.kind === 'machine') {
    return {
      id: `machine:${environment.deviceId}`,
      spec: { kind: 'machine', lifecycle: 'persistent' },
      scope: { deviceId: environment.deviceId, ...(environment.path ? { path: environment.path } : {}) },
    };
  }
  return undefined;
}

export interface AutoModeArgs {
  ownerId: string;
  agentSlug: string;
  conversationId?: string | undefined;
  workspaceRunId?: string | undefined;
}

export interface ToolAllowedArgs {
  ownerId: string;
  conversationId: string;
  tool: string;
}

export interface SettleClaimsArgs {
  ownerId: string;
  runId: string;
  outcome: string;
  reason?: string | undefined;
}

export function toolCallArgsOf(request: Pick<ToolRunRequest, 'nodeId' | 'call' | 'persona' | 'environment' | 'run' | 'approved'>): ToolCallArgs {
  const handle = handleFor(request.environment);
  return {
    ticket: ticketFor(request.run),
    nodeId: request.nodeId,
    name: request.call.name,
    arguments: request.call.arguments,
    callId: request.call.id,
    granted: request.persona.tools,
    ...(handle ? { environment: handle } : {}),
    ...(request.approved ? { approved: true } : {}),
  };
}
