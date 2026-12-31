import { ignore } from '@koala/engine-core/failures';
import type { ModelReach } from '@koala/harness-types';
import { attachmentsText, type MessageAttachment } from '../../engine/lib/attachments.js';
import { v4 as uuidv4 } from 'uuid';
import { DEFAULT_ENGINE_TASK_QUEUE, RUN_ABOUT_MEMO, RUN_AGENT_MEMO, RUN_CONVERSATION_MEMO, RUN_ID_MEMO, workflowOfRun } from '../temporal/contracts.js';
import type { SamplingConfig } from '@koala/harness-types';
import type { AgentRegistry } from './registry.js';
import type { BoundConversation } from '../conversation-binding.js';
import { machineChoiceId, type MachineChoice } from '@koala/agent-engine/procedure';
import type { ProcedureRunInput, RunTicket } from '../temporal/contracts.js';
import type { Principal } from '../../platform/index.js';
import type { GrantRequest, GrantStartedBy, RunCopies, TalkRemembered } from '../../engine/index.js';

export interface WorkflowStarter {
  start(
    workflowType: string,
    options: {
      workflowId: string;
      taskQueue: string;
      args: unknown[];
      owner: string;
      project?: string | undefined;
      memo: Record<string, unknown>;
    },
  ): Promise<{ workflowId: string }>;
  signal?(workflowId: string, name: string, payload: unknown): Promise<void>;
  query?<T>(workflowId: string, name: string): Promise<T>;
}

export interface StartRunRequest {
  ownerId: string;
  agentSlug: string;
  message: string;
  inputs?: Record<string, unknown> | undefined;
  conversationId?: string | undefined;
  modelId?: string | undefined;
  modelReach?: ModelReach | undefined;
  sampling?: SamplingConfig | undefined;
  procedureId?: string | undefined;
  runId?: string | undefined;
  bound?: Record<string, string> | undefined;
  asks?: string | undefined;
  about?: string | undefined;
  attachments?: MessageAttachment[] | undefined;
  messageId?: string | undefined;
  startedBy: GrantStartedBy;
  asker?: Principal | undefined;
  projectId?: string | undefined;
  keptTo?: string | undefined;
  remembers?: TalkRemembered | undefined;
}

export type ChatModel = { modelId: string } | { problem: string };
export interface StartedRun {
  runId: string;
  agentSlug: string;
  loopId: string;
}

export class UnknownProcedureError extends Error {
  constructor(id: string) {
    super(`There is no procedure called "${id}".`);
    this.name = 'UnknownProcedureError';
  }
}

export class MachineUnavailableError extends Error {
  constructor(reason: string) {
    super(`This run cannot go to that machine: ${reason}.`);
    this.name = 'MachineUnavailableError';
  }
}

export class EngineUnavailableError extends Error {
  constructor() {
    super('The engine is not connected to Temporal, so runs cannot be started right now.');
    this.name = 'EngineUnavailableError';
  }
}

import { UnknownAgentError } from './endpoints.js';
export { UnknownAgentError };

export interface RunStarterOptions {
  registry: AgentRegistry;
  copies: Pick<RunCopies, 'take' | 'keepForRun'>;
  principal: (ownerId: string) => Promise<Principal>;
  grants: { issue(request: GrantRequest): Promise<{ id: string }>; withdraw(id: string): Promise<void> };
  workflows: () => WorkflowStarter | undefined;
  taskQueue?: string | undefined;
  newRunId?: (() => string) | undefined;
  binding?: ((ownerId: string, conversationId: string, asker: Principal) => Promise<BoundConversation | undefined>) | undefined;
  continueAfterEvents?: number | undefined;
  machines: (ownerId: string, choice: MachineChoice) => Promise<string | undefined>;
  models: { route(ownerId: string, modelId?: string | null, endpointId?: string | null): Promise<{ provider: { id: string } }> };
  turns?: {
    open(turn: { ownerId: string; conversationId: string; runId: string; message: string; messageId?: string | undefined; asks?: string | undefined; attachments?: MessageAttachment[] | undefined; askedBy?: string | undefined }): Promise<void>;
    fail(turn: { ownerId: string; conversationId: string; runId: string }, why: string): Promise<void>;
  } | undefined;
}

const savesConversation = (procedure: { nodes: readonly { kind: string }[] }): boolean => procedure.nodes.some((node) => node.kind === 'save-conversation');

export const BINDING_INPUTS = ['treeId', 'tree', 'projectId', 'project', 'leafId', 'story', 'branchId', 'feature'] as const;

export function createRunStarter(options: RunStarterOptions) {
  const queue = options.taskQueue ?? DEFAULT_ENGINE_TASK_QUEUE;
  const newRunId = options.newRunId ?? (() => `run-${uuidv4()}`);

  const runnableFor = async (ownerId: string, agentSlug: string, procedureId: string | undefined, on: { modelId?: string | undefined; chat: boolean }) => {
    const agent = await options.registry.agent(ownerId, agentSlug);
    if (!agent) throw new UnknownAgentError(agentSlug);
    const runnable = await options.registry.runnable(ownerId, agentSlug, procedureId, on);
    if (!runnable) throw new UnknownProcedureError(procedureId ?? agent.procedure);
    return { agent, runnable };
  };

  return {
    async chatModel(ownerId: string, agentSlug: string, modelId?: string | undefined): Promise<ChatModel> {
      const { agent, runnable } = await runnableFor(ownerId, agentSlug, undefined, { modelId, chat: true });
      if (runnable.machine) return { modelId: machineChoiceId(runnable.machine) };
      try {
        return { modelId: (await options.models.route(ownerId, modelId, agent.model?.endpointId ?? undefined)).provider.id };
      } catch (err) {
        return { problem: (err as Error).message };
      }
    },

    async start(request: StartRunRequest): Promise<StartedRun> {
      const workflows = options.workflows();
      if (!workflows) throw new EngineUnavailableError();

      const { runnable } = await runnableFor(request.ownerId, request.agentSlug, request.procedureId, {
        modelId: request.modelId,
        chat: Boolean(request.conversationId),
      });
      if (runnable.machine) {
        const problem = await options.machines(request.ownerId, runnable.machine);
        if (problem) throw new MachineUnavailableError(problem);
      }
      const modelId = runnable.machine ? machineChoiceId(runnable.machine) : request.modelId;

      const runId = request.runId ?? newRunId();
      const { copy, contentNames, procedure } = await options.copies.take({ ownerId: request.ownerId, registry: options.registry, runnable, ...(request.conversationId ? { conversationId: request.conversationId } : {}) });
      await options.copies.keepForRun({ runId, ownerId: request.ownerId, copy, agentSlug: request.agentSlug, procedureId: procedure.id });

      const principal = request.asker ?? await options.principal(request.ownerId);
      const askedBy = request.asker && request.asker.id !== request.ownerId ? request.asker.id : undefined;
      const told = request.conversationId && options.binding
        ? await options.binding(request.ownerId, request.conversationId, principal)
        : undefined;
      const bound = told?.given;
      const grantProject = request.keptTo ?? request.projectId;
      const grant = await options.grants.issue({
        ownerId: request.ownerId,
        runId,
        principal,
        startedBy: request.startedBy,
        ...(grantProject ? { projectId: grantProject } : {}),
        ...(request.conversationId ? { conversationId: request.conversationId } : {}),
        ...(told?.aboutBuilds ? { aboutBuilds: true } : {}),
        ...(request.remembers ? { remembers: request.remembers } : {}),
      });
      const ticket: RunTicket = {
        runId,
        depth: 0,
        ownerId: request.ownerId,
        grantId: grant.id,
        agentSlug: request.agentSlug,
        ...(askedBy && request.projectId ? { projectId: request.projectId, keptTo: request.projectId } : {}),
        ...(request.keptTo ? { keptTo: request.keptTo, projectId: request.keptTo } : {}),
        ...(request.conversationId ? { conversationId: request.conversationId } : {}),
        trigger: 'user',
        ...(modelId ? { modelId } : {}),
        ...(runnable.inPlace ? { inPlace: true } : {}),
        ...(request.modelReach ? { modelReach: request.modelReach } : {}),
        ...(request.sampling ? { sampling: request.sampling } : {}),
        copy,
      };

      const given = Object.fromEntries(Object.entries(request.inputs ?? {})
        .filter(([name]) => !(BINDING_INPUTS as readonly string[]).includes(name)));

      const input: ProcedureRunInput = {
        ticket,
        procedure,
        contentNames,
        inputs: {
          ...given,
          ...(bound ?? {}),
          ...(request.bound ?? {}),
          ...(request.conversationId ? { conversationId: request.conversationId } : {}),
          message: `${request.message}${attachmentsText(request.attachments)}`,
        },
        ...(options.continueAfterEvents ? { continueAfterEvents: options.continueAfterEvents } : {}),
      };

      const turn = request.conversationId && options.turns && savesConversation(runnable.procedure)
        ? { ownerId: request.ownerId, conversationId: request.conversationId, runId }
        : undefined;
      if (turn) await options.turns!.open({ ...turn, message: request.message, ...(request.messageId ? { messageId: request.messageId } : {}), ...(request.asks ? { asks: request.asks } : {}), ...(request.attachments?.length ? { attachments: request.attachments } : {}), ...(askedBy ? { askedBy } : {}) });

      try {
        await workflows.start('AgentRunWorkflow', {
          workflowId: workflowOfRun(runId),
          taskQueue: queue,
          args: [input],
          owner: request.ownerId,
          project: request.keptTo ?? request.projectId ?? request.bound?.projectId ?? bound?.projectId,
          memo: {
            [RUN_ID_MEMO]: runId,
            [RUN_AGENT_MEMO]: request.agentSlug,
            ...(request.conversationId ? { [RUN_CONVERSATION_MEMO]: request.conversationId } : {}),
            ...(request.about ? { [RUN_ABOUT_MEMO]: request.about } : {}),
          },
        });
      } catch (err) {
        await options.grants.withdraw(grant.id);
        if (turn) await options.turns!.fail(turn, `the run could not start: ${(err as Error).message}`).catch(ignore('the start failure is thrown below, and a turn left open is closed the next time its conversation is read, its run not running'));
        throw err;
      }

      return { runId, agentSlug: request.agentSlug, loopId: runnable.procedure.id };
    },

    async answer(runId: string, nodeId: string, value: unknown): Promise<void> {
      const workflows = options.workflows();
      if (!workflows?.signal) throw new EngineUnavailableError();
      await workflows.signal(workflowOfRun(runId), 'answer', { nodeId, value });
    },

    async approve(runId: string, callId: string, allowed: boolean, forRun = false): Promise<void> {
      const workflows = options.workflows();
      if (!workflows?.signal) throw new EngineUnavailableError();
      await workflows.signal(workflowOfRun(runId), 'approve', { callId, allowed, forRun });
    },

    async cancel(runId: string, by?: string): Promise<void> {
      const workflows = options.workflows();
      if (!workflows?.signal) throw new EngineUnavailableError();
      await workflows.signal(workflowOfRun(runId), 'cancelRun', by ? { by } : undefined);
    },
  };
}

export type RunStarter = ReturnType<typeof createRunStarter>;
