import {
  callModel,
  circlingNotice,
  circlingNudge,
  silentNotice,
  silentNudge,
  createMonitorSet,
  fittedMaxTokens,
  createRunState,
  overthinkMonitor,
  sameCircle,
  type AgentDefinition,
  type EngineEndpoint,
} from '@koala/agent-engine';
import {
  asksNoModelOnMachine,
  machineOfRun,
  COMPACT_INSTRUCTIONS,
  DECIDE_INSTRUCTIONS,
  DEFAULT_COMPACT_AT,
  DEFAULT_COMPACT_KEEP,
  compactConversation,
  summaryRequest,
  type Compaction,
  DEFAULT_CONTEXT_MARGIN,
  DEFAULT_MIN_REPLY_TOKENS,
  FALLBACK_CONTEXT_TOKENS,
  promptCharacters,
  readDecision,
  replyExit,
  stepImplementation,
  toWireMessages,
  valueImplementation,
  type ChatMessage,
  type ModelBinding,
  type ModelReply,
  type NodeImplementation,
  type ToolSet,
} from '@koala/agent-engine/procedure';
import { toolSchemas } from '@koala/engine-core';
import type { ModelKind, SamplingConfig } from '@koala/harness-types';
import { registryFor } from '../registries/run-registry.js';
import type { HostNodeServices } from './services.js';

const roomForReply = (binding: ModelBinding, system: string, messages: readonly ChatMessage[]): number => fittedMaxTokens(
  {
    contextTokens: binding.contextTokens,
    contextMargin: DEFAULT_CONTEXT_MARGIN,
    minReplyTokens: DEFAULT_MIN_REPLY_TOKENS,
  } as never,
  binding.replyCeiling ?? Number.MAX_SAFE_INTEGER,
  promptCharacters(system, messages),
  binding.contextTokens,
);

const endpointOf = (provider: { id: string; name: string; model?: string | undefined; kind?: string | undefined }, baseUrl: string, apiKey: string | undefined, ownerId: string): EngineEndpoint => ({
  baseUrl,
  ...(apiKey ? { apiKey } : {}),
  ...(provider.model ? { model: provider.model } : {}),
  ...(provider.kind ? { kind: provider.kind as ModelKind } : {}),
  rateLimitKey: provider.id,
  ownerId,
  label: provider.name,
});

const numberUsage = (usage: Record<string, unknown> | undefined, key: string): number => {
  const value = usage?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
};

export function withTemperature(base: SamplingConfig | undefined, temperature: number | undefined): SamplingConfig | undefined {
  if (temperature === undefined) return base;
  return {
    ...(base ?? { toolTurn: {}, conversation: {} }),
    toolTurn: { ...(base?.toolTurn ?? {}), temperature },
    conversation: { ...(base?.conversation ?? {}), temperature },
  };
}

export type ModelNodeServices = Pick<HostNodeServices, 'registry' | 'models' | 'streamMonitors' | 'fetchImpl'>;

export function createModelNodes(services: ModelNodeServices): NodeImplementation[] {
  return [
    valueImplementation('persona', async ({ run }) => {
      const { ownerId } = run.launch;
      const slug = run.identity.agentId;
      const reads = await registryFor(services.registry, run.launch);
      const persona = await reads.agent(ownerId, slug);
      if (!persona) throw new Error(`there is no persona called "${slug}"`);

      return {
        outputs: {
          persona,
          prompt: persona.prompt.trim(),
          delegates: await reads.callable(ownerId, slug),
        },
      };
    }),

    valueImplementation('choose-model', async ({ node, inputs, run }) => {
      const persona = inputs.persona as AgentDefinition;
      const chosen = typeof node.settings.modelId === 'string' && node.settings.modelId.trim() ? node.settings.modelId.trim() : undefined;
      const onMachine = chosen ? undefined : machineOfRun(run, persona);
      if (onMachine) throw new Error(asksNoModelOnMachine(onMachine));
      const { copied } = await registryFor(services.registry, run.launch);
      const modelId = chosen ?? run.launch.modelId ?? copied?.modelOf(run.identity.agentId);
      const endpointId = persona.model?.endpointId ?? undefined;
      const { provider } = await services.models.resolveBaseUrl(run.launch.ownerId, modelId, endpointId);
      const temperature = typeof node.settings.temperature === 'number' ? node.settings.temperature : undefined;
      const sampling = withTemperature(run.launch.sampling ?? persona.sampling, temperature);

      const written = typeof node.settings.replyCeiling === 'number' ? node.settings.replyCeiling : persona.model?.replyCeiling;

      const binding: ModelBinding = {
        providerId: provider.id,
        label: provider.name,
        ...(provider.model ? { model: provider.model } : {}),
        ...(provider.kind ? { kind: provider.kind } : {}),
        ...(modelId ? { modelId } : {}),
        ...(endpointId ? { endpointId } : {}),
        contextTokens: provider.contextTokens ?? FALLBACK_CONTEXT_TOKENS,
        ...(written !== undefined ? { replyCeiling: written } : {}),
        ...(sampling ? { sampling } : {}),
        ...(persona.model?.reasoningEffort ? { reasoningEffort: persona.model.reasoningEffort } : {}),
      };

      return { outputs: { binding } };
    }),

    stepImplementation('call-model', async (request) => {
      const { node, inputs, run, execution } = request;
      const binding = inputs.binding as ModelBinding;
      const messages = inputs.messages as ChatMessage[];
      const tools = (inputs.tools as ToolSet | undefined) ?? [];
      const { provider, baseUrl, apiKey } = await services.models.resolveBaseUrl(run.launch.ownerId, binding.modelId, binding.endpointId);

      const endpoint: EngineEndpoint = endpointOf(provider, baseUrl, apiKey, run.launch.ownerId);

      const stopOverthinking = node.settings.stopOverthinking !== false;
      const lastAsk = [...messages].reverse().find((message) => message.role === 'user')?.content ?? '';
      const watching = () => createMonitorSet(
        stopOverthinking ? (services.streamMonitors?.(request) ?? [overthinkMonitor({ seed: lastAsk })]) : [],
      );
      let monitors = watching();
      let state = createRunState();
      const reasoningEffort = typeof node.settings.reasoningEffort === 'string' ? node.settings.reasoningEffort : binding.reasoningEffort;

      const usage: { rounds: number; cappedAt?: number; promptTokens: number; completionTokens: number; totalTokens: number } = {
        rounds: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
      };
      let circledBy: string | undefined;

      const ask = async (asked: ChatMessage[]) => {
        const allowed = typeof inputs.maxTokens === 'number'
          ? inputs.maxTokens
          : roomForReply(binding, inputs.system as string, asked);
        circledBy = undefined;
        const answered = await callModel(
          {
            endpoint,
            messages: toWireMessages(inputs.system as string, asked),
            ...(tools.length > 0 ? { tools: toolSchemas(tools) } : {}),
            maxTokens: allowed,
            ...(binding.sampling ? { sampling: binding.sampling } : {}),
            ...(reasoningEffort ? { reasoningEffort } : {}),
            ...(node.settings.toolChoice === 'none' ? { toolChoice: 'none' as const } : {}),
            ...(run.signal ? { signal: run.signal } : {}),
            ...(services.fetchImpl ? { fetchImpl: services.fetchImpl } : {}),
            onConnectionLost: (why) => {
              monitors = watching();
              state = createRunState();
              run.emit(connectionLostNotice(node.id, provider.name, why) as never);
            },
          },
          (event) => {
            if (event.kind === 'thinking' || event.kind === 'content') {
              run.emit({ type: event.kind, nodeId: node.id, delta: event.text } as never);
            }
            const stop = monitors.sink({ state })(event);
            if (typeof stop === 'string' && stop) circledBy = stop;
            return stop;
          },
        );
        usage.rounds += 1;
        usage.promptTokens += numberUsage(answered.usage, 'prompt_tokens');
        usage.completionTokens += numberUsage(answered.usage, 'completion_tokens');
        usage.totalTokens += numberUsage(answered.usage, 'total_tokens');
        if (answered.finishReason === 'length') usage.cappedAt = allowed;
        else delete usage.cappedAt;
        return { answered, circled: circledBy };
      };

      let { answered: result, circled: why } = await ask(messages);
      let before: string | undefined;
      let silentBefore: string | undefined;
      let nudges = 0;
      const MAX_NUDGES = 3;
      const saidNothing = () => !result.interrupted && replyExit({ ...result, id: '' }) === 'empty';
      while (
        nudges < MAX_NUDGES
        && (
          (result.interrupted && why && !(before !== undefined && sameCircle(before, result.thinking)))
          || (saidNothing() && !(silentBefore !== undefined && sameCircle(silentBefore, result.thinking)))
        )
      ) {
        nudges += 1;
        let nudge: string;
        if (result.interrupted && why) {
          before = result.thinking;
          run.emit({ type: 'notice', level: 'warn', nodeId: node.id, message: circlingNotice(why) } as never);
          nudge = circlingNudge(result.thinking);
        } else {
          silentBefore = result.thinking;
          run.emit({ type: 'notice', level: 'warn', nodeId: node.id, message: silentNotice } as never);
          nudge = silentNudge(result.thinking);
        }
        monitors = watching();
        state = createRunState();
        ({ answered: result, circled: why } = await ask([...messages, { role: 'user', content: nudge }]));
      }

      const reply: ModelReply = {
        id: `${node.id}#${execution}`,
        content: result.content,
        thinking: result.thinking,
        finishReason: result.finishReason,
        toolCalls: result.toolCalls,
      };

      if (result.interrupted) {
        return {
          interrupted: result.interrupted,
          outputs: { reply, toolCalls: reply.toolCalls, content: reply.content },
          usage,
        };
      }

      return {
        exit: replyExit(reply),
        outputs: { reply, toolCalls: reply.toolCalls, content: reply.content },
        usage,
      };
    }),

    stepImplementation('decide', async ({ node, inputs, run }) => {
      const binding = inputs.binding as ModelBinding;
      const { provider, baseUrl, apiKey } = await services.models.resolveBaseUrl(run.launch.ownerId, binding.modelId, binding.endpointId);
      const question = typeof node.settings.question === 'string' ? node.settings.question : '';
      const asked: ChatMessage[] = [{
        role: 'user',
        content: `Question: ${question}\n\nText:\n${typeof inputs.text === 'string' ? inputs.text : JSON.stringify(inputs.text, null, 2)}`,
      }];

      const room = roomForReply(binding, DECIDE_INSTRUCTIONS, asked);

      const result = await callModel(
        {
          endpoint: endpointOf(provider, baseUrl, apiKey, run.launch.ownerId),
          messages: toWireMessages(DECIDE_INSTRUCTIONS, asked),
          maxTokens: room,
          ...(binding.sampling ? { sampling: binding.sampling } : {}),
          ...(binding.reasoningEffort ? { reasoningEffort: binding.reasoningEffort } : {}),
          ...(run.signal ? { signal: run.signal } : {}),
          ...(services.fetchImpl ? { fetchImpl: services.fetchImpl } : {}),
          onConnectionLost: (why) => run.emit(connectionLostNotice(node.id, provider.name, why) as never),
        },
        () => undefined,
      );

      const usage = {
        rounds: 1,
        ...(result.finishReason === 'length' ? { cappedAt: room } : {}),
        promptTokens: numberUsage(result.usage, 'prompt_tokens'),
        completionTokens: numberUsage(result.usage, 'completion_tokens'),
        totalTokens: numberUsage(result.usage, 'total_tokens'),
      };
      if (result.interrupted) return { interrupted: result.interrupted, usage };

      const decision = readDecision(result.content);
      return { exit: decision, outputs: { decision, why: result.content.trim() }, usage };
    }),

    createCompactContextNode(services),
  ];
}

export const connectionLostNotice = (nodeId: string, model: string, why: string) => ({
  type: 'notice',
  level: 'warn',
  nodeId,
  message: `the connection to ${model} was lost (${why}); the question is asked again from the start once it answers`,
});

export function createCompactContextNode(services: Pick<HostNodeServices, 'models' | 'fetchImpl'>): NodeImplementation {
  return stepImplementation('compact-context', async ({ node, inputs, previous, run }) => {
    const binding = inputs.binding as ModelBinding;
    const done = await compactConversation(
      {
        messages: (inputs.messages as ChatMessage[] | undefined) ?? [],
        system: typeof inputs.system === 'string' ? inputs.system : '',
        binding,
        previous: previous?.compaction as Compaction | undefined,
        at: typeof node.settings.at === 'number' ? node.settings.at : DEFAULT_COMPACT_AT,
        keep: typeof node.settings.keep === 'number' ? node.settings.keep : DEFAULT_COMPACT_KEEP,
      },
      async (older) => {
        const { provider, baseUrl, apiKey } = await services.models.resolveBaseUrl(run.launch.ownerId, binding.modelId, binding.endpointId);
        const asked = summaryRequest(older);
        const result = await callModel(
          {
            endpoint: endpointOf(provider, baseUrl, apiKey, run.launch.ownerId),
            messages: toWireMessages(COMPACT_INSTRUCTIONS, asked),
            maxTokens: roomForReply(binding, COMPACT_INSTRUCTIONS, asked),
            ...(binding.sampling ? { sampling: binding.sampling } : {}),
            ...(run.signal ? { signal: run.signal } : {}),
            ...(services.fetchImpl ? { fetchImpl: services.fetchImpl } : {}),
            onConnectionLost: (why) => run.emit(connectionLostNotice(node.id, provider.name, why) as never),
          },
          () => undefined,
        );
        const usage = {
          promptTokens: numberUsage(result.usage, 'prompt_tokens'),
          completionTokens: numberUsage(result.usage, 'completion_tokens'),
          totalTokens: numberUsage(result.usage, 'total_tokens'),
        };
        if (result.interrupted) return { interrupted: result.interrupted, usage };
        const summary = result.content.trim();
        if (!summary) throw new Error('the model was asked to summarise the conversation to fit its context window and returned nothing');
        return { summary, usage };
      },
    );
    if ('interrupted' in done) return { interrupted: done.interrupted, ...(done.usage ? { usage: done.usage } : {}) };
    if (!done.compacted) return { exit: 'fits', outputs: { messages: done.messages, ...(done.compaction ? { compaction: done.compaction } : {}) } };
    run.emit({ type: 'notice', level: 'info', nodeId: node.id, message: `the conversation was summarised to fit the context window: ${done.compaction.through} earlier messages now stand as one summary` } as never);
    return { exit: 'compacted', outputs: { messages: done.messages, compaction: done.compaction }, ...(done.usage ? { usage: done.usage } : {}) };
  });
}
