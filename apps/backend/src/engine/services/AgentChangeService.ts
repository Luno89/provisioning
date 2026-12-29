import type { EvalRecordStore } from '../../checks/index.js';
import { handoffMessage, type AgentChange, type AgentChangeStatus, type PromptChange, type PromptComparison } from '../lib/agent-changes.js';
import type { SavePromptOutcome } from './AgentService.js';

export type AcceptChangeOutcome =
  | { accepted: true; change: AgentChange }
  | { accepted: false; status: 400 | 404 | 409; problems: string[] };

export class AgentChangeService {
  constructor(private readonly deps: {
    store: EvalRecordStore;
    savePrompt: (ownerId: string, agent: string, prompt: string, from: string) => Promise<SavePromptOutcome>;
    handOff: (ownerId: string, message: string) => Promise<{ conversationId: string; runId: string }>;
    now?: () => string;
  }) {}

  private now(): string {
    return this.deps.now?.() ?? new Date().toISOString();
  }

  async list(ownerId: string): Promise<AgentChange[]> {
    const all = await this.deps.store.getEvalRecords<AgentChange>('evalAgentChanges', ownerId, 1000);
    return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private async find(ownerId: string, id: string): Promise<AgentChange | undefined> {
    return (await this.deps.store.getEvalRecord<AgentChange>('evalAgentChanges', ownerId, id)) ?? undefined;
  }

  async pending(ownerId: string): Promise<PromptChange[]> {
    return (await this.list(ownerId)).filter((change): change is PromptChange => change.kind === 'prompt' && change.status === 'proposed');
  }

  private move(from: readonly AgentChangeStatus[], next: AgentChange): Promise<boolean> {
    return this.deps.store.moveEvalRecord('evalAgentChanges', from, next);
  }

  private async undoing<T>(claimed: AgentChange, was: AgentChange, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      await this.move([claimed.status], was);
      throw err;
    }
  }

  async comparing(ownerId: string, id: string): Promise<void> {
    const change = await this.find(ownerId, id);
    if (change?.kind === 'prompt' && change.status === 'proposed') await this.move(['proposed'], { ...change, status: 'comparing' });
  }

  async settle(ownerId: string, id: string, comparison: PromptComparison): Promise<PromptChange | undefined> {
    const change = await this.find(ownerId, id);
    if (change?.kind !== 'prompt' || (change.status !== 'comparing' && change.status !== 'proposed')) return undefined;
    const ready: PromptChange = { ...change, status: 'ready', comparison };
    return (await this.move(['comparing', 'proposed'], ready)) ? ready : undefined;
  }

  async accept(ownerId: string, id: string, edited?: unknown): Promise<AcceptChangeOutcome> {
    const change = await this.find(ownerId, id);
    if (!change || change.kind !== 'prompt') return { accepted: false, status: 404, problems: ['there is no prompt change with that id'] };
    if (change.status !== 'ready') return { accepted: false, status: 409, problems: [`it is ${change.status}; a prompt change is accepted once the bench has compared it`] };
    const prompt = typeof edited === 'string' && edited.trim() ? edited.trim() : change.prompt;
    const accepted: AgentChange = { ...change, prompt, status: 'accepted', decidedAt: this.now() };
    if (!(await this.move(['ready'], accepted))) return this.decidedMeanwhile(ownerId, id);
    const saved = await this.undoing(accepted, change, () => this.deps.savePrompt(ownerId, change.agent, prompt, change.currentPrompt));
    if (saved.saved) return { accepted: true, change: accepted };
    await this.move(['accepted'], change);
    return { accepted: false, status: saved.stale ? 409 : 400, problems: saved.problems };
  }

  async handOver(ownerId: string, id: string): Promise<AcceptChangeOutcome> {
    const change = await this.find(ownerId, id);
    if (!change || change.kind !== 'procedure') return { accepted: false, status: 404, problems: ['there is no procedure request with that id'] };
    if (change.status !== 'proposed') return { accepted: false, status: 409, problems: [`it is already ${change.status}`] };
    const claimed: AgentChange = { ...change, status: 'handed-over', decidedAt: this.now() };
    if (!(await this.move(['proposed'], claimed))) return this.decidedMeanwhile(ownerId, id);
    const { conversationId, runId } = await this.undoing(claimed, change, () => this.deps.handOff(ownerId, handoffMessage(change)));
    const handed: AgentChange = { ...claimed, conversationId, runId };
    await this.deps.store.saveEvalRecord('evalAgentChanges', handed);
    return { accepted: true, change: handed };
  }

  private async decidedMeanwhile(ownerId: string, id: string): Promise<AcceptChangeOutcome> {
    const now = await this.find(ownerId, id);
    return now
      ? { accepted: false, status: 409, problems: [`it is already ${now.status}`] }
      : { accepted: false, status: 404, problems: ['there is no change with that id'] };
  }

  async dismiss(ownerId: string, id: string): Promise<boolean> {
    const change = await this.find(ownerId, id);
    if (!change || !['proposed', 'comparing', 'ready'].includes(change.status)) return false;
    return this.move(['proposed', 'comparing', 'ready'], { ...change, status: 'dismissed', decidedAt: this.now() });
  }
}
