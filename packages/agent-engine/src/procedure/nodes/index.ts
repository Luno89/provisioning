import { NodeCatalogueError, createNodeCatalogue, type NodeCatalogue, type NodeDefinition } from '../definition.js';
import { HOST_OP_KIND, hostOpNode, operationProblems, type HostOperation } from '../host-operations.js';
import type { BuiltInNode, NodeImplementation } from '../implementation.js';
import { CONTEXT_NODES } from './context.js';
import { CONTROL_NODES } from './control.js';
import { ENVIRONMENT_NODES } from './environment.js';
import { INPUT_NODES } from './input.js';
import { MEMORY_NODES } from './memory.js';
import { MODEL_NODES } from './model.js';
import { SAFETY_NODES } from './safety.js';
import { CODE_NODES } from './code.js';
import { CONVERSATION_STORE_NODES } from './conversation-store.js';
import { TOOL_NODES } from './tools.js';

export const BUILT_IN_NODES: readonly BuiltInNode[] = [
  ...INPUT_NODES,
  ...MODEL_NODES,
  ...CONTEXT_NODES,
  ...MEMORY_NODES,
  ...TOOL_NODES,
  ...ENVIRONMENT_NODES,
  ...CONTROL_NODES,
  ...SAFETY_NODES,
  ...CODE_NODES,
  ...CONVERSATION_STORE_NODES,
];

export const BUILT_IN_DEFINITIONS: readonly NodeDefinition[] = BUILT_IN_NODES.map((node) => node.definition);

export const WORKFLOW_IMPLEMENTATIONS: readonly NodeImplementation[] = BUILT_IN_NODES
  .map((node) => node.implementation)
  .filter((implementation): implementation is NodeImplementation => implementation !== undefined);

export const ORCHESTRATION_KINDS: readonly string[] = BUILT_IN_NODES
  .filter((node) => node.definition.runs === 'orchestration')
  .map((node) => node.definition.kind);

export const HOST_KINDS: readonly string[] = BUILT_IN_NODES
  .filter((node) => node.implementation === undefined && node.definition.runs !== 'orchestration')
  .map((node) => node.definition.kind)
  .concat(HOST_OP_KIND);

export function builtInCatalogue(operations: readonly HostOperation[] = []): NodeCatalogue {
  const problems = operations.flatMap(operationProblems);
  if (problems.length > 0) throw new NodeCatalogueError(problems);
  return createNodeCatalogue([...BUILT_IN_DEFINITIONS, hostOpNode(operations)]);
}

export { loadConversation, saveConversation, CONVERSATION_STORE_NODES } from './conversation-store.js';
export { resolveTools, withdrawTools, describeEnvironmentNode, describeProcedure, describeTools, describeOutputsNode, warnRunningOut, text, buildContext, conversation, trimToolResults, truncateText, cappedText, handOffConversation, resolvedEnvironment, extendConversation, openingWith, clampToolResult, continuitySummary, compactConversation, pacingText, NO_ENVIRONMENT, type PacingNote, type HandOffSettings, type CompactionInput, type Compacted, type Summarised, compactContext, compactedView, compactionBoundary, summaryRequest, summaryMessage, COMPACT_INSTRUCTIONS, COMPACTION_PREFIX, DEFAULT_COMPACT_AT, DEFAULT_COMPACT_KEEP, DEFAULT_COMPACT_TAIL, SUMMARY_TOOL_CHARS, type Compaction } from './context.js';
export { condition, merge, collect, finish, delegate, fanOut, waitForPerson, CONDITION_ROOTS, FINISH_OUTCOMES } from './control.js';
export { together, branchesOf, branchProblems, TOGETHER_KIND, type Branch, type FailedBranch } from './together.js';
export { provisionSandbox, releaseSandbox } from './environment.js';
export { runInput, persona } from './input.js';
export { recallMemory, pointToMemories, saveMemory, MEMORY_CATEGORIES } from './memory.js';
export { chooseModel, fitReplyBudget, callModel, decide, readDecision, DECIDE_INSTRUCTIONS, DECISIONS, type Decision, DEFAULT_CONTEXT_MARGIN, DEFAULT_MIN_REPLY_TOKENS, FALLBACK_CONTEXT_TOKENS } from './model.js';
export { checkRepetition, checkStall, checkToolFailures } from './safety.js';
export { code, runCode, codeProblems, declaredSockets, codeTimeout, CODE_KIND, RUN_CODE_KIND, CODE_KINDS, type DeclaredSocket } from './code.js';
export { approveToolCalls, runToolCalls, callTool } from './tools.js';
export { callNeedsAsking, createOrchestrationNodes, REFUSED_CALL, NOT_RUN_CALL, RUN_IN_WORKSPACE, RUN_IN_WORKSPACE_TOOL, UNNAMED_MACHINE, machineOfRun, asksNoModelOnMachine,type WorkspaceEnvironment, type OrchestrationPorts, type ToolRunRequest, type ToolRunOutcome, type ChildRunRequest, type ApprovalRequest, type QuestionRequest, type QuestionAnswer } from './orchestration.js';
