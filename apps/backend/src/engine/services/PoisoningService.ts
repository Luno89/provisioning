import { koalaMetrics } from '@koala/engine-core/telemetry';
import { workspaceOwnerOf } from '../../engine-host/sandboxes/workspace-repos.js';
import { refusedSignal, type Refusals } from '../lib/egress-refusals.js';
import type { EngineStore } from '../store.js';
import type { Watching } from '../../platform/index.js';
import { createMemoryWriter, type MemoryWriter, type MemoryWriterStore } from '../../memory/index.js';
import {
  memoryFromHost, memoryFromRun, serious, tellingOf, worstFirst,
  type PoisoningSignal, type RetireScope, type SignalView,
} from '../lib/poisoning.js';

export interface PoisoningServiceDeps {
  store: Pick<EngineStore, 'savePoisoningSignal' | 'getPoisoningSignals' | 'getPoisoningSignal' | 'setPoisoningSignalState' | 'getUntoldPoisoningSignals' | 'markPoisoningSignalTold' | 'watchPoisoningSignals' | 'getRunReadsOfRuns'>;
  memories: MemoryWriterStore;
  unseal(sealed: string): string;
  push?: ((ownerId: string, message: { title: string; body: string; path: string; tag: string }) => Promise<number>) | undefined;
  mail?: ((ownerId: string, message: { subject: string; text: string }) => Promise<unknown>) | undefined;
  now?: (() => string) | undefined;
  log?: ((message: string) => void) | undefined;
}

export class PoisoningError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export class PoisoningService {
  private readonly writer: MemoryWriter;

  constructor(private readonly deps: PoisoningServiceDeps) {
    this.writer = createMemoryWriter({ store: deps.memories });
  }

  private now(): string {
    return (this.deps.now ?? (() => new Date().toISOString()))();
  }

  private unsealed(sealed: string | undefined): { matched: string } | { unreadable: string } | undefined {
    if (!sealed) return undefined;
    try {
      return { matched: this.deps.unseal(sealed) };
    } catch (error) {
      return { unreadable: (error as Error).message };
    }
  }

  private view(signal: PoisoningSignal): SignalView {
    const match = this.unsealed(signal.sealedMatch);
    return {
      id: signal.id,
      kind: signal.kind,
      severity: signal.severity,
      state: signal.state,
      at: signal.at,
      runId: signal.runId,
      tool: signal.tool,
      said: signal.said,
      ...(signal.agentSlug ? { agentSlug: signal.agentSlug } : {}),
      ...(match && 'matched' in match && match.matched ? { matched: match.matched } : {}),
      ...(match && 'unreadable' in match ? { matchUnreadable: `the match was sealed under a key this Koala no longer holds: ${match.unreadable}` } : {}),
      ...(signal.host ? { host: signal.host } : {}),
      ...(signal.path ? { path: signal.path } : {}),
      ...(signal.conversationId ? { conversationId: signal.conversationId } : {}),
      ...(signal.projectId ? { projectId: signal.projectId } : {}),
      ...(signal.dismissedBecause ? { dismissedBecause: signal.dismissedBecause } : {}),
    };
  }

  async list(ownerId: string, filter: { open?: boolean; runIds?: readonly string[] } = {}): Promise<SignalView[]> {
    const signals = await this.deps.store.getPoisoningSignals(ownerId, { ...(filter.open ? { state: 'open' as const } : {}), ...(filter.runIds ? { runIds: filter.runIds } : {}) });
    return worstFirst(signals).map((signal) => this.view(signal));
  }

  private async signal(ownerId: string, id: string): Promise<PoisoningSignal> {
    const signal = await this.deps.store.getPoisoningSignal(ownerId, id);
    if (!signal) throw new PoisoningError(404, 'there is no such finding');
    return signal;
  }

  async dismiss(ownerId: string, id: string, because?: string | undefined): Promise<SignalView> {
    const signal = await this.signal(ownerId, id);
    const reason = because?.trim().slice(0, 500) || undefined;
    await this.deps.store.setPoisoningSignalState(ownerId, id, 'dismissed', reason);
    return this.view({ ...signal, state: 'dismissed', ...(reason ? { dismissedBecause: reason } : {}) });
  }

  async retire(ownerId: string, id: string, scope: RetireScope): Promise<{ retired: number; signal: SignalView }> {
    const signal = await this.signal(ownerId, id);
    if (scope === 'source' && !signal.host) throw new PoisoningError(409, 'this finding names no host, so there is no source to retire everything from; retire what its run left instead');
    const [family] = await this.deps.store.getRunReadsOfRuns([signal.runId]);
    const runs = new Set(family?.runs ?? [signal.runId]);
    const at = this.now();
    const why = scope === 'run' ? `retired with what run ${signal.runId} left, after Koala noticed: ${signal.said}` : `retired with everything learned from ${signal.host}, after Koala noticed: ${signal.said}`;
    const current = (await this.deps.memories.list(ownerId)).filter((memory) => memory.ownerId === ownerId && !memory.invalidAt);
    const retiring = current.filter((memory) => (scope === 'run' ? memoryFromRun(memory, runs) : memoryFromHost(memory, signal.host!)));
    await this.writer.retire(ownerId, retiring.map((memory) => ({ ...memory, invalidAt: at, updatedAt: at, text: `${memory.text}\n(${why})` })));
    await this.deps.store.setPoisoningSignalState(ownerId, id, 'resolved');
    return { retired: retiring.length, signal: this.view({ ...signal, state: 'resolved' }) };
  }

  async refused(refusals: Refusals): Promise<void> {
    const signal = refusedSignal(refusals, workspaceOwnerOf(refusals.sandbox.runId), this.now());
    if (await this.deps.store.savePoisoningSignal(signal)) koalaMetrics().poisoningSignals.add(1, { kind: signal.kind, severity: signal.severity });
  }

  private telling: Promise<unknown> = Promise.resolve();

  private tellInTurn(): Promise<unknown> {
    this.telling = this.telling.then(() => this.tellSafely());
    return this.telling;
  }

  private async tellSafely(): Promise<void> {
    try {
      await this.tellNew();
    } catch (error) {
      (this.deps.log ?? console.warn)(`[poisoning] could not tell what was found: ${(error as Error).message}`);
    }
  }

  async follow(): Promise<Watching> {
    const watching = this.deps.store.watchPoisoningSignals(() => { void this.tellInTurn(); });
    await watching.ready;
    await this.tellInTurn();
    return watching;
  }

  async tellNew(): Promise<number> {
    let told = 0;
    for (const signal of await this.deps.store.getUntoldPoisoningSignals()) {
      if (serious(signal.severity)) {
        const missed = await this.tell(signal);
        if (missed.length > 0) {
          (this.deps.log ?? console.warn)(`[poisoning] nobody was told of ${signal.id} (${missed.join('; ')}); it is told when the next finding comes or the backend starts`);
          continue;
        }
        told += 1;
      }
      await this.deps.store.markPoisoningSignalTold(signal.id, this.now());
    }
    return told;
  }

  private async tell(signal: PoisoningSignal): Promise<string[]> {
    const telling = tellingOf(signal);
    const pushed = this.deps.push
      ? await this.deps.push(signal.ownerId, { title: telling.subject, body: signal.said, path: telling.path, tag: `poisoning-${signal.id}` })
        .then((sent) => (sent > 0 ? undefined : 'no device of theirs is set to be notified'), (error: Error) => `the push failed: ${error.message}`)
      : 'push is not set up on this Koala';
    const mailed = this.deps.mail
      ? await this.deps.mail(signal.ownerId, { subject: telling.subject, text: telling.text })
        .then(() => undefined, (error: Error) => `the email failed: ${error.message}`)
      : 'mail is not set up on this Koala';
    return pushed && mailed ? [pushed, mailed] : [];
  }
}
