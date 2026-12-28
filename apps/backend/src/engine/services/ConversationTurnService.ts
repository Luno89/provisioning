import { closeTurn, openTurn, type Conversation } from '../lib/conversations.js';
import type { MessageAttachment } from '../lib/attachments.js';
import { replyFromLog, type TurnLogEntry } from '../lib/turn-log.js';

export const ENDED_UNSAVED = 'the run ended before it saved its reply';

export class ConversationTurnService {
  constructor(private readonly deps: {
    store: {
      getConversation(ownerId: string, id: string): Promise<Conversation | undefined>;
      saveConversation(conversation: Conversation): Promise<void>;
    };
    log: { getTurnLog(ownerId: string, turnId: string, after: number): Promise<TurnLogEntry[]> };
    running: (runId: string) => Promise<boolean>;
    posted: (ownerId: string, conversationId: string, projectId?: string) => void;
    now?: (() => string) | undefined;
  }) {}

  private now(): string {
    return this.deps.now?.() ?? new Date().toISOString();
  }

  private async save(conversation: Conversation): Promise<void> {
    await this.deps.store.saveConversation(conversation);
    this.deps.posted(conversation.ownerId, conversation.id, conversation.projectId);
  }

  async open(turn: { ownerId: string; conversationId: string; runId: string; message: string; messageId?: string | undefined; asks?: string | undefined; askedBy?: string | undefined; attachments?: MessageAttachment[] | undefined }): Promise<void> {
    const existing = await this.deps.store.getConversation(turn.ownerId, turn.conversationId);
    await this.save(openTurn(existing, { ...turn, now: this.now() }));
  }

  async fail(turn: { ownerId: string; conversationId: string; runId: string }, why: string): Promise<void> {
    const conversation = await this.deps.store.getConversation(turn.ownerId, turn.conversationId);
    if (!conversation) return;
    const now = this.now();
    await this.save(closeTurn(conversation, turn.runId, { content: '', at: now, interruptedReason: why }, now));
  }

  async settle(conversation: Conversation): Promise<Conversation> {
    const live = conversation.liveTurn;
    if (!live) return conversation;
    let running: boolean;
    try {
      running = await this.deps.running(live.runId);
    } catch (err) {
      return { ...conversation, liveTurn: { ...live, unknown: `Koala can't tell whether this turn still runs: ${(err as Error).message}` } };
    }
    if (running) return conversation;
    const reply = replyFromLog(await this.deps.log.getTurnLog(conversation.ownerId, live.runId, 0), live.runId);
    const now = this.now();
    const settled = closeTurn(conversation, live.runId, {
      content: reply.content,
      at: now,
      ...(reply.reasoning.trim() ? { reasoning: reply.reasoning } : {}),
      ...(reply.toolCalls.length ? { toolCalls: reply.toolCalls } : {}),
      interruptedReason: ENDED_UNSAVED,
    }, now);
    await this.save(settled);
    return settled;
  }
}
