import { reopening, type Database, type Reopening } from '../../platform/index.js';
import { securitySubject, type NewSecurityEvent } from '../lib/security-events.js';
import type { OwedEvent, OwedEvents } from './owed-events.js';
import { newSecurityEvent, type SecurityEvents } from './SecurityEvents.js';

export const RECORD_AGAIN_FIRST_MS = 5_000;
export const RECORD_AGAIN_MOST_MS = 15 * 60_000;

export interface SecurityHappening {
  happened(event: NewSecurityEvent, told?: { alreadyMailed: boolean }): Promise<void>;
}

export interface UnrecordedEvent {
  id: string;
  person: string;
  subject: string;
  at: string;
  attempts: number;
  lastTriedAt: string;
  why: string;
  alreadyMailed: boolean;
  lostOnRestart?: string | undefined;
}

type Waiting = OwedEvent & { notOnDisk?: string | undefined };

export class SecurityHappenings implements SecurityHappening {
  private readonly waiting = new Map<string, Waiting>();
  private readonly again: Reopening;
  private trying: Promise<void> | undefined;
  private next: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(private readonly deps: {
    db: Pick<Database, 'accounts' | 'transaction'>;
    events: Pick<SecurityEvents, 'write'>;
    owed: OwedEvents;
    log: (line: string) => void;
    now?: (() => Date) | undefined;
    again?: Reopening | undefined;
  }) {
    this.again = deps.again ?? reopening(RECORD_AGAIN_FIRST_MS, RECORD_AGAIN_MOST_MS);
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  async start(): Promise<void> {
    for (const owed of await this.deps.owed.all()) this.waiting.set(owed.event.id, owed);
    this.round();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.next);
  }

  async settled(): Promise<void> {
    while (this.trying) await this.trying;
  }

  async happened(given: NewSecurityEvent, told: { alreadyMailed: boolean } = { alreadyMailed: false }): Promise<void> {
    const event = newSecurityEvent(given, this.now());
    try {
      await this.deps.db.transaction((tx) => this.deps.events.write(event, tx, told));
    } catch (err) {
      const why = (err as Error).message;
      const owed: OwedEvent = { event, alreadyMailed: told.alreadyMailed, attempts: 1, lastTriedAt: this.now().toISOString(), why };
      await this.keep(owed);
      this.deps.log(`[security-events] ${event.kind} of ${event.ownerId} could not be written down: ${why}; it is kept and tried again`);
      this.later();
    }
  }

  private async keep(owed: OwedEvent): Promise<void> {
    try {
      await this.deps.owed.keep(owed);
      this.waiting.set(owed.event.id, owed);
    } catch (err) {
      const notOnDisk = (err as Error).message;
      this.waiting.set(owed.event.id, { ...owed, notOnDisk });
      this.deps.log(`[security-events] ${owed.event.kind} of ${owed.event.ownerId} could not be kept on disk either: ${notOnDisk}; it is lost if this process stops before it is written down`);
    }
  }

  private later(): void {
    if (this.closed || this.trying || this.next) return;
    this.next = this.again.later(() => {
      this.next = undefined;
      this.round();
    });
    this.next.unref();
  }

  private round(): void {
    this.trying = this.tryAll().finally(() => {
      this.trying = undefined;
      if (this.waiting.size) this.later();
      else this.again.reset();
    });
  }

  private async tryAll(): Promise<void> {
    for (const { notOnDisk, ...owed } of [...this.waiting.values()]) {
      const { event, alreadyMailed } = owed;
      try {
        await this.writtenOnce(owed);
        if (!notOnDisk) await this.deps.owed.drop(event.id);
        this.waiting.delete(event.id);
      } catch (err) {
        const tried: OwedEvent = { event, alreadyMailed, attempts: owed.attempts + 1, lastTriedAt: this.now().toISOString(), why: (err as Error).message };
        if (notOnDisk) await this.keep(tried);
        else this.waiting.set(event.id, tried);
        this.deps.log(`[security-events] ${event.kind} of ${event.ownerId} is still not written down: ${tried.why}; it is tried again`);
      }
    }
  }

  private writtenOnce({ event, alreadyMailed }: OwedEvent): Promise<void> {
    const { accounts } = this.deps.db;
    return this.deps.db.transaction(async (tx) => {
      if (await accounts.hasSecurityEvent(event.id, tx) || !await accounts.getUserById(event.ownerId, tx)) return;
      await this.deps.events.write(event, tx, { alreadyMailed });
    });
  }

  async unrecorded(): Promise<UnrecordedEvent[]> {
    return Promise.all([...this.waiting.values()].map(async ({ event, alreadyMailed, attempts, lastTriedAt, why, notOnDisk }) => ({
      id: event.id,
      person: (await this.deps.db.accounts.getUserById(event.ownerId))?.email ?? event.ownerId,
      subject: securitySubject(event),
      at: event.at,
      attempts,
      lastTriedAt,
      why,
      alreadyMailed,
      ...(notOnDisk ? { lostOnRestart: notOnDisk } : {}),
    })));
  }
}
