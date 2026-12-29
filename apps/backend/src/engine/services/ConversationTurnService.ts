import type { Conversation, TurnClosing, TurnOpening, TurnPlaced } from '../lib/conversations.js';
import { replyFromLog, type TurnLogEntry } from '../lib/turn-log.js';

export const ENDED_UNSAVED = 'the run ended before it saved its reply';

export class ConversationTurnService {
  constructor(private readonly deps: {
    store: {
      openTurn(turn: TurnOpening): Promise<Conversation>;
      closeTurn(turn: TurnClosing): Promise<Conversation | undefined>;
    };
    log: { getTurnLog(ownerId: string, turnId: string, after: number): Promise<TurnLogEntry[]> };
    running: (runId: string) => Promise<boolean>;
    posted: (ownerId: string, conversationId: string, projectId?: string) => void;
    now?: (() => string) | undefined;
  }) {}

  private now(): string {
    return this.deps.now?.() ?? new Date().toISOString();
  }

  private tell(conversation: Conversation): Conversation {
    this.deps.posted(conversation.ownerId, conversation.id, conversation.projectId);
    return conversation;
  }

  private async close(turn: TurnPlaced, reply: Omit<TurnClosing['reply'], 'at'>): Promise<Conversation | undefined> {
    const now = this.now();
    const closed = await this.deps.store.closeTurn({ ...turn, reply: { ...reply, at: now }, now });
    return closed && this.tell(closed);
  }

  async open(turn: Omit<TurnOpening, 'now'>): Promise<void> {
    this.tell(await this.deps.store.openTurn({ ...turn, now: this.now() }));
  }

  async fail(turn: TurnPlaced, why: string): Promise<void> {
    await this.close(turn, { content: '', interruptedReason: why });
  }

  async settle(conversation: Conversation): Promise<Conversation | undefined> {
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
    return this.close({ ownerId: conversation.ownerId, conversationId: conversation.id, runId: live.runId }, {
      content: reply.content,
      ...(reply.reasoning.trim() ? { reasoning: reply.reasoning } : {}),
      ...(reply.toolCalls.length ? { toolCalls: reply.toolCalls } : {}),
      interruptedReason: ENDED_UNSAVED,
    });
  }
}
