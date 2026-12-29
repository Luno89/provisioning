import type { ModelReach } from '@koala/harness-types';
import { attachmentsText, type MessageAttachment } from './attachments.js';
import type { Artifact, ChildSteps } from '@koala/agent-engine/procedure';
import { allowed, authorize, projectResource, PROJECT_ASKS, type ProjectRole } from '../../platform/lib/permissions.js';
import type { Principal } from '../../platform/index.js';
import { DEFAULT_CHAT_AGENT } from '../../memory/lib/conclusions.js';

export type MessageAuthor = { kind: 'person'; id: string } | { kind: 'agent'; slug: string } | { kind: 'platform' };

export type NoticeKind = 'preview-ready' | 'release-live' | 'release-failed' | 'tree-quiet' | 'leaf-failed' | 'secret-needed' | 'workspace-ready' | 'workspace-waiting' | 'workspace-failed' | 'client-database-awaited' | 'alert-firing' | 'alert-resolved' | 'run-revoked';
export type NoticeAction = 'open-preview' | 'open-app' | 'cut-over' | 'open-tree' | 'open-story' | 'enter-secret' | 'open-workspace' | 'open-settings' | 'open-monitoring';

export interface ConversationNotice {
  key: string;
  kind: NoticeKind;
  text: string;
  refs: { projectId?: string | undefined; releaseId?: string | undefined; treeId?: string | undefined; branchId?: string | undefined; leafId?: string | undefined; requestId?: string | undefined; deploymentId?: string | undefined; clusterId?: string | undefined; runId?: string | undefined };
  line?: string | undefined;
  actions: NoticeAction[];
}

const BUILD_NOTICES: ReadonlySet<NoticeKind> = new Set(['preview-ready', 'release-live', 'release-failed', 'client-database-awaited']);

export const aboutBuilds = (message: Pick<ConversationMessage, 'role' | 'notice'>): boolean =>
  message.role === 'notice' && message.notice !== undefined && BUILD_NOTICES.has(message.notice.kind);

export const withoutBuilds = <M extends Pick<ConversationMessage, 'role' | 'notice'>>(messages: readonly M[]): M[] =>
  messages.filter((message) => !aboutBuilds(message));

export const NOTICE_PREFIX = 'From the platform, not the person: ';

export function noticeMessage(notice: ConversationNotice, at: string): ConversationMessage {
  return { role: 'notice', author: { kind: 'platform' }, content: notice.text, at, notice };
}

export interface ConversationMessage {
  id?: string;
  role: 'user' | 'assistant' | 'notice';
  author?: MessageAuthor;
  notice?: ConversationNotice;
  content: string;
  reasoning?: string;
  at: string;

  toolCalls?: ConversationToolCall[];
  attachments?: MessageAttachment[] | undefined;
  runId?: string;
  interruptedReason?: string;
}

export interface ConversationToolCall {
  id: string;
  name: string;
  args: string;
  ok: boolean;
  digest: string;
  artifacts?: Artifact[];
  child?: ChildSteps;
}

export const MAX_TOOL_CALL_ARGS = 300;
export const MAX_TOOL_CALL_DIGEST = 300;
export const MAX_TOOL_CALLS_PER_MESSAGE = 40;

export interface Conversation {
  id: string;
  ownerId: string;
  title: string;
  messages: ConversationMessage[];
  modelId?: string | undefined;
  agentSlug?: string | undefined;
  modelReach?: ModelReach | undefined;
  treeId?: string | undefined;
  projectId?: string | undefined;
  kind?: 'channel' | 'item' | undefined;
  leafId?: string | undefined;
  branchId?: string | undefined;
  mcpServers?: string[] | undefined;
  platformNamespaces?: string[] | undefined;
  compaction?: { summary: string; through: number } | undefined;
  liveTurn?: { runId: string; startedAt: string; unknown?: string | undefined } | undefined;
  allowedTools?: string[] | undefined;
  autoMode?: boolean | undefined;
  machineSessions?: Record<string, string> | undefined;
  createdAt: string;
  updatedAt: string;
}

export class NoNoteToAskError extends Error {
  constructor(at: string) {
    super(`There is no posted message from ${at} in this conversation that Koala has not been asked about.`);
    this.name = 'NoNoteToAskError';
  }
}

export const noteAt = (conversation: Pick<Conversation, 'messages'> | undefined, at: string, content: string, by?: string): number =>
  conversation?.messages.findIndex((message) => message.role === 'user' && !message.runId && message.at === at && message.content === content
    && (by === undefined || (message.author?.kind === 'person' && message.author.id === by))) ?? -1;

export function openTurn(existing: Conversation | undefined, turn: { ownerId: string; conversationId: string; runId: string; message: string; now: string; messageId?: string | undefined; asks?: string | undefined; askedBy?: string | undefined; attachments?: MessageAttachment[] | undefined }): Conversation {
  const base: Conversation = existing ?? { id: turn.conversationId, ownerId: turn.ownerId, title: titleFrom(turn.message), messages: [], createdAt: turn.now, updatedAt: turn.now };
  if (base.messages.some((message) => message.runId === turn.runId)) return base;
  const note = turn.asks ? noteAt(base, turn.asks, turn.message, turn.askedBy) : -1;
  if (turn.asks && note === -1) throw new NoNoteToAskError(turn.asks);
  const messages = note === -1
    ? [...base.messages, { ...(turn.messageId ? { id: turn.messageId } : {}), role: 'user' as const, author: { kind: 'person' as const, id: turn.askedBy ?? turn.ownerId }, content: turn.message, at: turn.now, runId: turn.runId, ...(turn.attachments?.length ? { attachments: turn.attachments } : {}) }]
    : base.messages.map((message, index) => (index === note ? { ...message, runId: turn.runId } : message));
  return {
    ...base,
    messages,
    liveTurn: { runId: turn.runId, startedAt: turn.now },
    updatedAt: turn.now,
  };
}

export function closeTurn(conversation: Conversation, runId: string, reply: Omit<ConversationMessage, 'role' | 'runId'>, now: string): Conversation {
  const { liveTurn, ...rest } = conversation;
  const still = liveTurn && liveTurn.runId !== runId ? { liveTurn } : {};
  if (conversation.messages.some((message) => message.role === 'assistant' && message.runId === runId)) return { ...rest, ...still };
  return { ...rest, ...still, messages: [...conversation.messages, { role: 'assistant', ...reply, runId }], updatedAt: now };
}

export type ChatItem = { kind: 'story'; leafId: string } | { kind: 'feature'; branchId: string };

export const itemChatIdFor = (item: ChatItem): string => (item.kind === 'story' ? `story-${item.leafId}` : `feature-${item.branchId}`);

export const channelIdFor = (projectId: string): string => `channel-${projectId}`;

export const MAX_POSTED = 20_000;

export function personMessage(ownerId: string, content: string, at: string, attachments: readonly MessageAttachment[] = []): ConversationMessage | { problem: string } {
  const text = String(content ?? '').trim();
  if (!text && !attachments.length) return { problem: 'the message is empty' };
  if (text.length > MAX_POSTED) return { problem: `a message is at most ${MAX_POSTED} characters` };
  return { role: 'user', author: { kind: 'person', id: ownerId }, content: text, at, ...(attachments.length ? { attachments: [...attachments] } : {}) };
}

export type ChatKind = Conversation['kind'];

export const postedNotToYou = (who: string): string => `${who} posted, not to you: `;

export const SOMEONE = 'Someone';

export function heardAs(message: Pick<ConversationMessage, 'role' | 'author' | 'content' | 'runId' | 'attachments'>, kind: ChatKind, names: Readonly<Record<string, string>>): string {
  const said = `${message.content}${message.role === 'user' ? attachmentsText(message.attachments) : ''}`;
  if (!kind || message.role !== 'user' || message.author?.kind !== 'person') return said;
  const who = names[message.author.id] ?? SOMEONE;
  if (kind === 'channel' && !message.runId) return `${postedNotToYou(who)}${said}`;
  return `${who}: ${said}`;
}

export const peopleIn = (messages: readonly Pick<ConversationMessage, 'author'>[]): string[] =>
  [...new Set(messages.flatMap((message) => (message.author?.kind === 'person' ? [message.author.id] : [])))];

export function withAuthorNames<T extends { messages: ConversationMessage[] }>(conversation: T, viewerId: string, names: Readonly<Record<string, string>>): T & { messages: (ConversationMessage & { authorName?: string })[] } {
  return {
    ...conversation,
    messages: conversation.messages.map((message) => {
      if (message.author?.kind !== 'person' || message.author.id === viewerId) return message;
      return { ...message, authorName: names[message.author.id] ?? SOMEONE };
    }),
  };
}

export type ConversationReached<C> = { found: C } | { status: 403 | 404; error: string };

export interface ConversationProject {
  id: string;
  ownerId?: string | undefined;
  roles: readonly ProjectRole[];
}

const NO_SUCH_CONVERSATION = { status: 404, error: 'No such conversation' } as const;

export function conversationReach<C extends Pick<Conversation, 'id' | 'ownerId' | 'projectId'>>(conversations: readonly C[], projects: readonly ConversationProject[], principal: Principal, id: string, action: 'see' | 'message' | 'ask'): ConversationReached<C> {
  const conversation = conversations.find((held) => held.id === id);
  if (!conversation) return NO_SUCH_CONVERSATION;
  if (conversation.ownerId === principal.id) return { found: conversation };
  const project = conversation.projectId === undefined ? undefined : projects.find((held) => held.id === conversation.projectId && held.ownerId === conversation.ownerId);
  if (!project) return NO_SUCH_CONVERSATION;
  const resource = projectResource(project);
  if (!allowed(principal, 'see', resource)) return NO_SUCH_CONVERSATION;
  const decision = authorize(principal, action, resource);
  return decision.allowed ? { found: conversation } : { status: 403, error: decision.error };
}

export function seesBuilds(principal: Principal, conversation: Pick<Conversation, 'ownerId' | 'projectId'>, projects: readonly ConversationProject[]): boolean {
  if (conversation.ownerId === principal.id) return true;
  const project = conversation.projectId === undefined ? undefined : projects.find((held) => held.id === conversation.projectId && held.ownerId === conversation.ownerId);
  return project !== undefined && allowed(principal, PROJECT_ASKS.readBuilds, projectResource(project));
}

export const collaboratorAgent =(conversation: Pick<Conversation, 'agentSlug'>): string => conversation.agentSlug ?? DEFAULT_CHAT_AGENT;

export function chatFraming(chat: { kind: ChatKind; item?: 'story' | 'feature' | undefined }, who: string): string | undefined {
  if (chat.kind === 'channel') {
    return [
      'This is the project\'s channel, where people talk about its work with each other.',
      'You answer only when someone asks you, with @koala or Ask Koala.',
      `Messages posted here that were not to you are in the conversation as "<who> posted, not to you:". Read them for what is being discussed and by whom, but do not act on them unless you are asked to.`,
      `${who} is asking you now.`,
    ].join(' ');
  }
  if (chat.kind === 'item') {
    const subject = chat.item ?? 'story';
    return `This is the chat about the ${subject} below. Every message here is to you; each says who wrote it. ${who} is talking with you now.`;
  }
  return undefined;
}

const MAX_TITLE = 120;

export function titleFrom(message: string): string {
  const flat = String(message ?? '').replace(/\s+/g, ' ').trim();
  if (!flat) return 'New conversation';
  return flat.length > MAX_TITLE ? `${flat.slice(0, MAX_TITLE - 1)}…` : flat;
}
