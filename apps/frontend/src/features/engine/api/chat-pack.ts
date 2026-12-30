import type { ModelReach } from '@koala/harness-types'
import type { Artifact, ChildSteps } from '@koala/agent-engine/procedure';

import { api } from '../../../api/client';
import { apiPath } from '@koala/engine-core/url-path';

export const chatPackKeys = {
  conversations: () => ['chat-pack-conversations'] as const,
  conversation: (id: string) => ['chat-pack-conversation', id] as const,
  context: (id: string) => ['chat-pack-conversation', id, 'context'] as const,
};

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `ConversationNotice` and `MessageAuthor` in apps/backend/src/engine/lib/conversations.ts.
 */
export type NoticeKind = 'preview-ready' | 'release-live' | 'release-failed' | 'tree-quiet' | 'leaf-failed' | 'secret-needed' | 'workspace-ready' | 'workspace-waiting' | 'workspace-failed' | 'client-database-awaited' | 'alert-firing' | 'alert-resolved' | 'run-revoked' | 'design-changed' | 'design-approved' | 'design-taken-back'
export type NoticeAction = 'open-preview' | 'open-app' | 'cut-over' | 'open-tree' | 'open-story' | 'enter-secret' | 'open-workspace' | 'open-settings' | 'open-monitoring'

export interface ConversationNotice {
  key: string;
  kind: NoticeKind;
  text: string;
  refs: { projectId?: string | undefined; releaseId?: string | undefined; treeId?: string | undefined; branchId?: string | undefined; leafId?: string | undefined; requestId?: string | undefined; deploymentId?: string | undefined; clusterId?: string | undefined; runId?: string | undefined };
  line?: string | undefined;
  actions: NoticeAction[];
}

export type MessageAuthor = { kind: 'person'; id: string } | { kind: 'agent'; slug: string } | { kind: 'platform' }

export interface MessageReaction {
  emoji: string;
  count: number;
  mine: boolean;
  names: string[];
}

export interface ChatConversationMessage {
  id?: string | undefined;
  reactions?: MessageReaction[] | undefined;
  editedAt?: string | undefined;
  deletedAt?: string | undefined;
  role: 'user' | 'assistant' | 'notice';
  author?: MessageAuthor | undefined;
  authorName?: string | undefined;
  attachments?: import('../../files').MessageAttachment[] | undefined;
  notice?: ConversationNotice | undefined;
  content: string;
  at?: string | undefined;
  runId?: string | undefined;
  reasoning?: string | undefined;
  toolCalls?: Array<{
    id: string;
    name: string;
    args: string;
    ok: boolean;
    digest: string;
    artifacts?: Artifact[] | undefined;
    child?: ChildSteps | undefined;
  }> | undefined;
  interruptedReason?: string | undefined;
  hidden?: 'builds' | undefined;
}

export interface ChatConversation {
  id: string;
  title: string;
  ownerId?: string | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
  messageCount?: number | undefined;
  modelId?: string | null | undefined;
  agentSlug?: string | null | undefined;
  modelReach?: ModelReach | undefined;
  autoMode?: boolean | undefined;
  kind?: 'channel' | 'item' | undefined;
  treeId?: string | undefined;
  leafId?: string | undefined;
  branchId?: string | undefined;
  mcpServers?: string[] | undefined;
  projectId?: string | undefined;
  liveTurn?: { runId: string; startedAt: string; unknown?: string | undefined; hidden?: 'builds' | undefined } | undefined;
  messages?: ChatConversationMessage[] | undefined;
}

export type Conversation = ChatConversation;

export const listChatConversations = (): Promise<ChatConversation[]> =>
  api.get<ChatConversation[]>('/conversations').then((r) => r.data);

export const getChatConversation = (id: string): Promise<ChatConversation | null> =>
  api.get<ChatConversation>(apiPath`/conversations/${id}`).then((r) => r.data);

export interface ConversationContext {
  given: Record<string, string>
  text: string
}

export const getConversationContext = (id: string): Promise<ConversationContext> =>
  api.get<ConversationContext>(apiPath`/conversations/${id}/context`).then((r) => r.data);

export interface ConversationBinding {
  treeId?: string | undefined;
  projectId?: string | undefined;
}

export const createChatConversation = (title?: string, binding: ConversationBinding = {}): Promise<ChatConversation> =>
  api.post<ChatConversation>('/conversations', {
    title,
    ...(binding.treeId ? { treeId: binding.treeId } : {}),
    ...(binding.projectId ? { projectId: binding.projectId } : {}),
  }).then((r) => r.data);

export interface SinceLastHere {
  at: string;
  messageId: string;
  messages: number;
}

export const markRoomRead = (conversationId: string, upTo?: string): Promise<SinceLastHere | undefined> =>
  api.post<{ since?: SinceLastHere }>(apiPath`/conversations/${conversationId}/read`, upTo === undefined ? {} : { upTo }).then((r) => r.data.since);

export const reactToMessage =(conversationId: string, messageId: string, emoji: string): Promise<void> =>
  api.put(apiPath`/conversations/${conversationId}/messages/${messageId}/reactions/${emoji}`, {}).then(() => undefined);

export const unreactToMessage = (conversationId: string, messageId: string, emoji: string): Promise<void> =>
  api.delete(apiPath`/conversations/${conversationId}/messages/${messageId}/reactions/${emoji}`).then(() => undefined);

export const editMessage = (conversationId: string, messageId: string, content: string): Promise<void> =>
  api.patch(apiPath`/conversations/${conversationId}/messages/${messageId}`, { content }).then(() => undefined);

export const deleteMessage = (conversationId: string, messageId: string): Promise<void> =>
  api.delete(apiPath`/conversations/${conversationId}/messages/${messageId}`).then(() => undefined);

export const deleteChatConversation = (id: string): Promise<void> =>
  api.delete(apiPath`/conversations/${id}`).then(() => undefined);

export const patchChatConversation = (
  id: string,
  patch: { modelId?: string | null | undefined; agentSlug?: string | null | undefined; modelReach?: ModelReach | undefined },
): Promise<ChatConversation> =>
  api.patch<ChatConversation>(apiPath`/conversations/${id}`, patch).then((r) => r.data);
