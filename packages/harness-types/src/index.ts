export type WorkspaceLanguage = 'node' | 'python' | 'go' | 'base';

export type ModelKind = 'vllm' | 'tabbyapi' | 'radiance';

export type ModelReach = 'handoffs' | 'chat';

export interface AgentStep {
  step: number;
  reasoning?: string;
  content?: string;
  toolCalls: { name: string; arguments: string }[];
  toolResults: { name: string; result: string }[];
  tokens: number;
  truncated?: boolean;
}

export interface ConversationMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: { id: string; name: string; arguments: string }[];
  toolCallId?: string;
  name?: string;
  truncated?: boolean;
}

export interface AgentRequest {
  systemPrompt: string;
  kickoff: string;
  model?: string | undefined;
  tools: { name: string; description: string }[];
  parameters: Record<string, unknown>;
  unsupported?: string[];
  fromProfile?: string[];
  fromPersona?: string[];
  fromPack?: string[];
  ranAs?: {
    packId: string;
    slug: string;
    packUpdatedAt: string;
    sampling: SamplingConfig;
    budget: BudgetConfig;
    endpoint?: { id: string; source: 'request' | 'pack' | 'global' | 'sole' };
  };
  loop?: { maxSteps: number; think: boolean; toolResultCap: number };
}

export type Overrides = Record<string, unknown>;

export type TunablePlacement = 'body' | 'template_vars' | 'loop';

export type TunableType = 'number' | 'boolean' | 'string' | 'enum';

export interface Tunable {
  key: string;
  label: string;
  group: 'sampling' | 'loop' | 'prompt';
  type: TunableType;
  placement: TunablePlacement;
  field?: string;
  engine?: ModelKind;
  min?: number;
  max?: number;
  step?: number;
  options?: unknown[];
  choicesFrom?: 'models';
  settableAt?: ('profile' | 'persona' | 'pack' | 'request')[];
  choices?: { value: string; label: string; note?: string }[];
  default?: unknown;
  path?: string;
  promptId?: string;
  suggested?: unknown[];
  note?: string;
  source: string;
}

export interface EffectiveKnob {
  key: string;
  label: string;
  group: Tunable['group'];
  value: unknown;
  source: 'harness' | 'adopted';
  note?: string;
  sourceFile: string;
}

export type ExperimentOverrides = Overrides & { language?: WorkspaceLanguage };

export interface ExperimentVariant {
  label: string;
  packId: string;
}

export interface TaskFile {
  path: string;
  content: string;
}

export interface ExperimentTask {
  id: string;
  name: string;
  prompt: string;
  verifyCommand: string;
  planning?: boolean;
  seed?: TaskFile[];
  solution?: TaskFile[];
  language?: WorkspaceLanguage;
}

export type ExperimentStatus = 'draft' | 'running' | 'complete' | 'failed';

export interface VariantResult {
  label: string;
  taskId?: string;
  succeeded: boolean;
  verified: boolean;
  verifyExitCode: number;
  verifyOutput: string;
  steps: number;
  tokensUsed: number;
  durationMs: number;
  summary: string;
  transcript: string[];
  request?: AgentRequest;
  conversation?: ConversationMessage[];
  expected?: { verifyCommand: string; note: string };
  trace?: AgentStep[];
  evidence?: { diff?: string; diffTruncated?: boolean };
  toolsUsed?: string[];
  usedDedicatedTool?: boolean;
  error?: string;
}

export interface ExperimentRun {
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'complete' | 'failed';
  model?: string;
  profileOverrides?: Overrides;
  results: VariantResult[];
  progress?: string | undefined;
  error?: string | undefined;
}

export interface RunSummary {
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'complete' | 'failed';
  model?: string;
  verified: number;
  runs: number;
  attempted: number;
  broken: number;
}

export interface Experiment {
  id: string;
  ownerId: string;
  name: string;
  runs?: ExperimentRun[];
  tasks?: ExperimentTask[];
  task?: string;
  verifyCommand?: string;
  language: WorkspaceLanguage;
  variants: ExperimentVariant[];
  repeats: number;
  status: ExperimentStatus;
  results: VariantResult[];
  progress?: string | undefined;
  error?: string | undefined;
  createdAt: string;
  updatedAt: string;
  running?: boolean;
}

export interface ResultSummary {
  label: string;
  taskId: string;
  succeeded: boolean;
  verified: boolean;
  verifyExitCode: number;
  steps: number;
  tokensUsed: number;
  durationMs: number;
  toolsUsed?: string[];
  usedDedicatedTool?: boolean;
  error?: string;
}

export interface TaskSummary {
  id: string;
  name: string;
  language?: WorkspaceLanguage;
}

export interface ExperimentSummary {
  id: string;
  ownerId: string;
  name: string;
  language: WorkspaceLanguage;
  tasks: TaskSummary[];
  variants: ExperimentVariant[];
  repeats: number;
  status: ExperimentStatus;
  results: ResultSummary[];
  history: RunSummary[];
  progress?: string | undefined;
  error?: string | undefined;
  createdAt: string;
  updatedAt: string;
  running?: boolean;
}

export interface ExperimentRunStarted {
  experimentId: string;
  taskId: string;
  taskName: string;
  label: string;
  repeat: number;
  done: number;
  total: number;
}

export interface ExperimentStepEvent {
  experimentId: string;
  taskId: string;
  label: string;
  step: AgentStep;
}

export interface ExperimentRunFinished {
  experimentId: string;
  taskId: string;
  label: string;
  verified: boolean;
  succeeded: boolean;
  steps: number;
  error?: string;
}

export interface PromotionProvenance {
  experimentId: string;
  experimentName: string;
  variantLabel: string;
  verified: number;
  runs: number;
  tasks: number;
  wasBest: boolean;
  promotedAt: string;
}

export interface ProfileVersion {
  id: string;
  packId?: string;
  from?: PromotionProvenance;
  supersededAt: string;
}

export interface HarnessProfile {
  ownerId: string;
  packId?: string;
  from?: PromotionProvenance;
  history?: ProfileVersion[];
  updatedAt: string;
}

export interface PromotionStanding {
  label: string;
  verified: number;
  runs: number;
  attempted: number;
  broken: number;
  tasks: number;
  rank: number;
  wasBest: boolean;
  behindBy: number;
  medianTokens: number;
}

export interface PackChange {
  path: string;
  from: unknown;
  to: unknown;
}

export interface HarnessSetting {
  label: string;
  value: string;
  note?: string;
  source: string;
}

export interface HarnessSection {
  id: string;
  title: string;
  summary: string;
  settings: HarnessSetting[];
}

export interface HarnessConfig {
  sections: HarnessSection[];
  prompts: { id: string; title: string; text: string }[];
  languages: { id: WorkspaceLanguage; image: string; summary: string }[];
  models: { id: string; name: string; model: string; source: string; kind?: ModelKind }[];
  limits: {
    maxVariants: number;
    maxRepeats: number;
    maxTaskChars: number;
    maxTasks: number;
    maxTotalRuns: number;
  };
  tunables: Tunable[];
  effective: EffectiveKnob[];
}

export type PersonaEgressRule =
  | { cidr: string; namespace?: undefined; ports?: number[] }
  | { namespace: string; cidr?: undefined; ports?: number[] };

export interface Persona {
  id: string;
  ownerId?: string;
  builtIn?: boolean;
  name: string;
  basedOn?: string;
  description?: string;
  systemPrompt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SamplingConfig {
  toolTurn: Record<string, number | string | boolean>;
  conversation: Record<string, number | string | boolean>;
  byEngine?: Record<string, Record<string, number | string | boolean>>;
}

export interface CompactionConfig {
  softThreshold: number;
  hardThreshold: number;
  criticalThreshold: number;
  liveTailTurns: number;
  preserveHeadTurns: number;
  maxOutputChars: number;
  outputHeadRatio: number;
  memoryChars: number;
  maxBranchMessages: number;
  reasoningKeptTurns: number;
  goalChars?: number | undefined;
  maxDiscoveries?: number | undefined;
  discoveryChars?: number | undefined;
  elidePayloadAboveBytes?: number | undefined;
}

export interface BudgetConfig {
  replyTokens: {
    tool: number;
    thinking: number;
    writingFiles: number;
    plan: number;
    ceiling: number;
  };
  contextTokens: number;
  contextMargin: number;
  minReplyTokens: number;
  rounds: number;
  proposalsPerReply: number;
  toolResultChars: number;
  conversationChars: number;
  conversationGrowth: number;
  messageChars: number;
  run: {
    steps: number; tokens: number; researchSteps: number; wrapUpSteps: number;
    withdraw?: { afterStep: number; tools: string[] };
    pacing?: { atRemaining: number; message: string }[];
  };
  handoff: {
    at: number;
    tail: number;
    reasoningKept: number;
    goalChars: number;
    discoveryChars: number;
    discoveries: number;
    listedProposals: number;
  };
  record: {
    callsPerRound: number;
    argChars: number;
    digestChars: number;
    traceReasoning: number;
    traceContent: number;
    traceToolResult: number;
    traceToolArgs: number;
  };
  compaction?: CompactionConfig;
}

export interface PromptConfig {
  pressure: { compactAt: number; minimalAt: number; noticeAt: number };
  sections: {
    role: { admin: string; escalated: string; standard: string };
    secrets: string;
    toolGuidance: string;
    services: { none: string; heading: string };
    memories: string;
    pressureNotice: string;
    toolDiscipline: string;
    planning?: string;
    ambientPlanning?: string;
    extraction?: string;
    assignmentNudge?: string;
  };
}

export interface PersonaPack {
  id: string;
  ownerId?: string;
  slug: string;
  name: string;
  description?: string;
  personaId: string;
  basedOn?: string;
  tools: string[];
  mcp?: string[];
  canRunLeaf?: boolean;
  output?: string;
  tunedFor?: string;
  sampling: SamplingConfig;
  budget: BudgetConfig;
  prompt: PromptConfig;
  model?: { endpointId?: string | null };
  derivedFrom?: { packId: string; experimentId: string; label: string };

  overthinking?: {
    sensitivity?: 'low' | 'medium' | 'high';
    ngramRepeatCap?: number;
    failureThreshold?: number;
  };

  builtIn?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ToolEffect = 'read' | 'write' | 'propose';

export type RunOutcome =
  | 'verified'
  | 'wrong'
  | 'incomplete'
  | 'broken';

export interface OutcomeCounts {
  verified: number;
  wrong: number;
  incomplete: number;
  broken: number;
}

export type PlanStatus = 'proposed' | 'superseded' | 'adopting' | 'adopted' | 'rejected' | 'failed';

export interface TaskChecks {
  command?: string | undefined;
  expects?: string[] | undefined;
  fileExists?: string | undefined;
  contentPath?: string | undefined;
  contentPattern?: string | undefined;
  httpUrl?: string | undefined;
  httpStatus?: number | undefined;
  e2e?: { specs: string[]; url?: string | undefined } | undefined;
}

export interface PlanTask {
  key: string;
  title: string;
  description: string;
  role: string;
  doneMeans: string;
  dependsOn: string[];
  checks?: TaskChecks | undefined;
}

export interface PlanLeaf {
  key: string;
  title: string;
  body: string;
  brief: string;
  dependsOn: string[];
  tasks: PlanTask[];
}

export interface PlanBranch {
  title: string;
  leaves: PlanLeaf[];
}

export interface NewTreeSpec {
  name: string;
  type: string;
  version?: string | undefined;
  goal?: string | undefined;
  serviceName?: string | undefined;
  joins?: { treeId: string; treeName: string; projectId?: string | undefined } | undefined;
  release?: { agent: string; app?: string | undefined } | undefined;
  startsFrom?: 'client-database' | undefined;
}

export interface Plan {
  treeId?: string | undefined;
  tree?: NewTreeSpec | undefined;
  planDoc: string;
  branches: PlanBranch[];
}

export type LeafPlanMode = 'replan' | 'breakdown';

export interface LeafPlan {
  treeId: string;
  leafId: string;
  leafTitle: string;
  mode: LeafPlanMode;
  why: string;
  body?: string | undefined;
  brief: string;
  tasks: PlanTask[];
}

export interface StoryEdit {
  leafId: string;
  title?: string | undefined;
  body?: string | undefined;
  brief?: string | undefined;
  dependsOn?: string[] | undefined;
  addTasks?: PlanTask[] | undefined;
  dropTasks?: string[] | undefined;
  rework?: boolean | undefined;
}

export interface StorySnapshot {
  leafId: string;
  title: string;
  status: string;
  body?: string | undefined;
  points?: number | undefined;
  dependsOn: string[];
  tasks: { id: string; title: string; status: string }[];
}

export interface ItemChange {
  treeId: string;
  why: string;
  edit?: StoryEdit | undefined;
  add?: { branchId: string; branchTitle: string; leaves: PlanLeaf[]; newBranch?: boolean | undefined } | undefined;
  cancel?: string[] | undefined;
  points?: { leafId: string; points: number }[] | undefined;
  before: StorySnapshot[];
  outcome: string[];
  names?: Record<string, string> | undefined;
}

export interface AdoptedPlan {
  treeId: string;
  branchIds: string[];
  leafIds: Record<string, string>;
  taskIds: Record<string, string>;
  commit?: string | undefined;
}

export interface PlanProposal {
  id: string;
  ownerId: string;
  conversationId?: string | undefined;
  runId?: string | undefined;
  projectId?: string | undefined;
  status: PlanStatus;
  plan?: Plan | undefined;
  leafPlan?: LeafPlan | undefined;
  change?: ItemChange | undefined;
  reason?: string | undefined;
  adopted?: AdoptedPlan | undefined;
  createdAt: string;
  updatedAt: string;
}

export type SecretRequestStatus = 'requested' | 'provided' | 'provisioned' | 'dismissed';

export interface SecretRequest {
  id: string;
  ownerId: string;
  projectId: string;
  key: string;
  description: string;
  secretReference: string;
  status: SecretRequestStatus;
  source?: string | undefined;
  conversationId?: string | undefined;
  runId?: string | undefined;
  treeId?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export type McpRequestStatus = 'requested' | 'enabled' | 'dismissed';

export interface McpRequest {
  id: string;
  ownerId: string;
  conversationId: string;
  server: string;
  why: string;
  status: McpRequestStatus;
  runId?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export type ActionKind = 'deploy_app' | 'deploy_project' | 'set_project_env' | 'add_project_dependency' | 'add_app_spec' | 'add_mcp_server' | 'set_release' | 'set_tree_model' | 'set_alert';
export type ActionStatus = 'proposed' | 'applying' | 'applied' | 'rejected' | 'failed';

export type ProposalPart =
  | { kind: 'text'; text: string }
  | { kind: 'fields'; fields: { label: string; value: string; code?: boolean | undefined }[] }
  | { kind: 'code'; label?: string | undefined; code: string };

export interface ProposalSection {
  title?: string | undefined;
  folded?: string | undefined;
  parts: ProposalPart[];
}

export interface ProposalStarted {
  server?: { id: string; name: string; added: boolean } | undefined;
  images?: string[] | undefined;
}

export type ProposalStepState = 'done' | 'running' | 'failed';

export interface ProposalProgress {
  steps: { label: string; state: ProposalStepState; detail?: string | undefined }[];
  done: boolean;
  ready?: string | undefined;
  server?: { id: string; name: string } | undefined;
}

export interface ActionProposal {
  id: string;
  ownerId: string;
  kind: ActionKind;
  summary: string;
  why?: string | undefined;
  sections?: ProposalSection[] | undefined;
  started?: ProposalStarted | undefined;
  detail: string[];
  params: Record<string, string>;
  status: ActionStatus;
  result?: string | undefined;
  reason?: string | undefined;
  conversationId?: string | undefined;
  treeId?: string | undefined;
  runId?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface EgressGrantRecord {
  id: string;
  ownerId: string;
  agentSlug: string;
  host: string;
  ports?: number[] | undefined;
  reason?: string | undefined;
  approvedBy: string;
  approvedAt: string;
  revokedAt?: string | undefined;
  revokedBy?: string | undefined;
}

export type EgressRequestStatus = 'requested' | 'allowed' | 'dismissed';

export interface EgressRequest {
  id: string;
  ownerId: string;
  agentSlug: string;
  host: string;
  ports?: number[] | undefined;
  why: string;
  status: EgressRequestStatus;
  conversationId?: string | undefined;
  treeId?: string | undefined;
  runId?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export type AccessRequestStatus = 'requested' | 'granted' | 'dismissed';

export interface AccessRequest {
  id: string;
  ownerId: string;
  conversationId: string;
  namespaces: string[];
  why: string;
  status: AccessRequestStatus;
  runId?: string | undefined;
  createdAt: string;
  updatedAt: string;
}
