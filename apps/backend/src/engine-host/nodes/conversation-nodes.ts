import {
  NOT_RUN_CALL,
  summaryMessage,
  type Compaction,
  valueImplementation,
  stepImplementation,
  fillTemplate,
  MissingValue,
  type ChatMessage,
  type ModelReply,
  type NodeImplementation,
  type NodeRequest,
  type ToolResult,
} from '@koala/agent-engine/procedure';
import { aboutBuilds, closeTurn, heard, heardAs, NOTICE_PREFIX, openTurn, peopleIn, summaryTellsBuilds, titleFrom, type ChatKind, type TurnClosing, type TurnOpening } from '../../engine/lib/conversations.js';
import type { Conversation, ConversationMessage, ConversationToolCall } from '../../engine/index.js';

export interface ConversationStore {
  get(ownerId: string, id: string): Promise<Conversation | undefined>;
  create(conversation: Conversation): Promise<unknown>;
  open(turn: TurnOpening): Promise<unknown>;
  close(turn: TurnClosing): Promise<unknown>;
  names?(ids: readonly string[]): Promise<Record<string, string>>;
  hearsBuilds?(runId: string, conversation: Pick<Conversation, 'ownerId' | 'projectId'>): Promise<boolean>;
  tellsBuilds?(runId: string): Promise<void>;
  toldBuilds?(runId: string): Promise<boolean>;
}

export function inMemoryConversations(rows: Conversation[] = []): ConversationStore {
  const held = (ownerId: string, id: string): number => rows.findIndex((one) => one.id === id && one.ownerId === ownerId);

  return {
    get: async (ownerId, id) => rows[held(ownerId, id)],
    create: async (conversation) => {
      if (held(conversation.ownerId, conversation.id) === -1) rows.push(conversation);
    },
    open: async (turn) => {
      const at = held(turn.ownerId, turn.conversationId);
      const opened = openTurn(rows[at], turn);
      if (at === -1) rows.push(opened); else rows[at] = opened;
    },
    close: async ({ ownerId, conversationId, runId, reply, now, ...kept }) => {
      const at = held(ownerId, conversationId);
      const conversation = rows[at];
      if (conversation) rows[at] = closeTurn(conversation, runId, reply, now, kept);
    },
  };
}

export const idFrom = (request: NodeRequest): string => {
  const written = { id: String(request.node.settings.id ?? '') };

  try {
    const filled = fillTemplate(written, {
      values: (request.inputs.values as Record<string, unknown> | undefined) ?? {},
      text: '',
    }, request.node.id);

    return String(filled.id ?? '').trim() || request.run.identity.runId;
  } catch (err) {
    if (err instanceof MissingValue) return request.run.identity.runId;
    throw err;
  }
};

export interface Speakers {
  kind?: ChatKind;
  names?: Readonly<Record<string, string>> | undefined;
}

const saysSomething = (message: ConversationMessage): boolean => !message.deletedAt && (message.content.trim() !== '' || Boolean(message.attachments?.length));

export function asChatMessages(stored: readonly ConversationMessage[], speakers: Speakers = {}): ChatMessage[] {
  return heard(stored)
    .filter(saysSomething)
    .map((message: ConversationMessage) => (message.role === 'notice'
      ? { role: 'user' as const, content: `${NOTICE_PREFIX}${message.content}` }
      : { role: message.role, content: heardAs(message, speakers.kind, speakers.names ?? {}) }));
}

export interface LoadedHistory {
  base: number;
  ends: number[];
}

export interface Hears {
  builds: boolean;
}

export function loadedMessages(conversation: Pick<Conversation, 'messages' | 'compaction' | 'liveTurn' | 'kind'> | undefined, runId?: string, names?: Readonly<Record<string, string>>, hears: Hears = { builds: true }): { messages: ChatMessage[]; history: LoadedHistory; tellsBuilds: boolean } {
  const answering = runId && conversation?.liveTurn?.runId === runId ? runId : undefined;
  const stored = conversation?.messages ?? [];
  const kept = conversation?.compaction && conversation.compaction.through <= stored.length ? conversation.compaction : undefined;
  const summaryOfBuilds = kept !== undefined && summaryTellsBuilds({ messages: stored, compaction: kept });
  const compaction = hears.builds || !summaryOfBuilds ? kept : undefined;
  const base = compaction?.through ?? 0;
  const lead = compaction ? [summaryMessage(compaction.summary)] : [];
  const rest = stored.slice(base);
  const heard = (message: ConversationMessage): boolean =>
    !(Boolean(answering) && message.role === 'user' && message.runId === answering) && (hears.builds || !aboutBuilds(message));
  let count = lead.length;
  const ends = rest.map((message) => {
    if (saysSomething(message) && heard(message)) count += 1;
    return count;
  });
  return {
    messages: [...lead, ...asChatMessages(rest.filter(heard), { kind: conversation?.kind, names })],
    history: { base, ends },
    tellsBuilds: hears.builds && (summaryOfBuilds || rest.some(aboutBuilds)),
  };
}

export function storedCompaction(compaction: unknown, history: unknown): { summary: string; through: number } | undefined {
  const sent = compaction as Compaction | undefined;
  const loaded = history as LoadedHistory | undefined;
  if (!sent || typeof sent.summary !== 'string' || typeof sent.through !== 'number' || !loaded || !Array.isArray(loaded.ends)) return undefined;
  const covered = loaded.ends.filter((end) => end <= sent.through).length;
  return covered > 0 ? { summary: sent.summary, through: loaded.base + covered } : undefined;
}

export function asStoredToolCalls(
  reply: ModelReply,
  results: readonly ToolResult[],
): ConversationToolCall[] {
  return asStoredToolCallsMany([reply], results);
}

export function asStoredToolCallsMany(
  replies: readonly ModelReply[],
  results: readonly ToolResult[],
): ConversationToolCall[] {
  const seenReplies = new Map<string, ModelReply>();
  for (const reply of replies) {
    if (reply && !seenReplies.has(reply.id)) seenReplies.set(reply.id, reply);
  }

  const seenCalls = new Set<string>();
  const calls: ConversationToolCall[] = [];
  for (const reply of seenReplies.values()) {
    for (const call of reply.toolCalls) {
      if (seenCalls.has(call.id)) continue;
      seenCalls.add(call.id);
      const answer =
        results.find((result) => result.forReply === reply.id && result.callId === call.id)
        ?? results.find((result) => result.callId === call.id);
      calls.push({
        id: call.id,
        name: call.name,
        args: call.arguments,
        ok: answer ? answer.ok : false,
        digest: answer ? answer.content : NOT_RUN_CALL,
        ...(answer?.artifacts?.length ? { artifacts: answer.artifacts } : {}),
        ...(answer?.child ? { child: answer.child } : {}),
      });
    }
  }
  return calls;
}

function readRoundRecords(request: NodeRequest): { reply: ModelReply; results: ToolResult[] }[] {
  const raw = request.inputs.rounds;
  if (!Array.isArray(raw)) return [];

  return raw
    .filter((entry): entry is { reply: ModelReply; results: ToolResult[] } =>
      Boolean(entry)
      && typeof entry === 'object'
      && Array.isArray((entry as { results?: unknown }).results))
    .map((entry) => ({
      reply: (entry as { reply: ModelReply }).reply,
      results: (entry as { results: ToolResult[] }).results.filter(
        (result) => Boolean(result) && typeof result === 'object',
      ),
    }))
    .filter((round) => round.reply && Array.isArray(round.reply.toolCalls));
}

function machineSession(value: unknown): { key: string; id: string } | undefined {
  const { key, id } = (value ?? {}) as { key?: unknown; id?: unknown };
  return typeof key === 'string' && key && typeof id === 'string' && id ? { key, id } : undefined;
}

export function createConversationNodes(store: ConversationStore): NodeImplementation[] {
  return [
    valueImplementation('load-conversation', async (request) => {
      const id = idFrom(request);
      const found = id ? await store.get(request.run.launch.ownerId, id) : undefined;
      const names = found?.kind && store.names ? await store.names(peopleIn(found.messages)) : undefined;
      const builds = found && store.hearsBuilds ? await store.hearsBuilds(request.run.identity.runId, found) : true;
      const { messages, history, tellsBuilds } = loadedMessages(found, request.run.identity.runId, names, { builds });
      if (tellsBuilds) await store.tellsBuilds?.(request.run.identity.runId);

      return { outputs: { messages, found: Boolean(found), history, sessions: found?.machineSessions ?? {} } };
    }),

    stepImplementation('save-conversation', async (request) => {
      const id = idFrom(request);
      const reply = request.inputs.reply as ModelReply | undefined;
      if (!reply) return { exit: 'failed', outputs: { conversation: id } };

      const asked = String(request.inputs.asked ?? '');
      const ownerId = request.run.launch.ownerId;
      const runId = request.run.identity.runId;
      const results = ((request.inputs.results as ToolResult[][] | undefined) ?? []).flat();
      const rounds = readRoundRecords(request);
      const now = new Date().toISOString();

      const existing = await store.get(ownerId, id);

      const written = existing?.messages ?? [];
      const last = written[written.length - 1];
      const beforeLast = written[written.length - 2];
      if (
        !last?.runId && last?.role === 'assistant' && last.content === reply.content
        && (asked.trim() ? beforeLast?.role === 'user' && beforeLast.content === asked : true)
      ) {
        return { exit: 'saved', outputs: { conversation: id } };
      }

      const toolCalls = rounds.length
        ? asStoredToolCallsMany([...rounds.map((round) => round.reply), reply], [...rounds.flatMap((round) => round.results), ...results])
        : asStoredToolCalls(reply, results);

      const ending = request.run.ending;
      const given = typeof request.inputs.reason === 'string' ? request.inputs.reason.trim() : '';
      const stopped = reply.content.trim()
        ? undefined
        : given || (ending && ending.outcome !== 'ok' ? ending.reason ?? `the turn ended ${ending.outcome} before it answered` : undefined);

      const nodeTitle = String(request.node.settings.title ?? '').trim();
      const turn = { ownerId, conversationId: id, runId };
      if (asked.trim()) await store.open({ ...turn, message: asked, now, title: nodeTitle });
      else if (!existing) await store.create({ id, ownerId, title: nodeTitle || titleFrom(asked), messages: [], createdAt: now, updatedAt: now });

      const compaction = storedCompaction(request.inputs.compaction, request.inputs.history);
      const madeWithout = compaction !== undefined && store.toldBuilds !== undefined && summaryTellsBuilds({ messages: written, compaction }) && !(await store.toldBuilds(runId));

      await store.close({
        ...turn,
        now,
        reply: {
          author: { kind: 'agent', slug: request.run.identity.agentId },
          content: reply.content,
          at: now,
          ...(reply.thinking.trim() ? { reasoning: reply.thinking } : {}),
          ...(toolCalls.length ? { toolCalls } : {}),
          ...(stopped ? { interruptedReason: stopped } : {}),
        },
        compaction: compaction && madeWithout ? { ...compaction, withoutBuilds: true } : compaction,
        session: machineSession(request.inputs.session),
      });

      return { exit: 'saved', outputs: { conversation: id } };
    }),
  ];
}
