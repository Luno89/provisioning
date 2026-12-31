import { randomUUID } from 'node:crypto';
import { eventView, keptUntil, mailedTo, type NewSecurityEvent, type SecurityEvent, type SecurityEventView, type SignedFrom } from '../lib/security-events.js';
import type { Database, Tx } from '../../platform/index.js';import type { AccountsStore, EventsPage } from '../store.js';

export const EVENTS_SHOWN = 50;

export const newSecurityEvent = (event: NewSecurityEvent, at: Date): SecurityEvent => ({ id: randomUUID(), at: at.toISOString(), ...event });

export interface SecurityRecorder {
  record(events: NewSecurityEvent | readonly NewSecurityEvent[], change?: (tx: Tx) => Promise<void | boolean>): Promise<boolean>;
}

export interface CliSignIns {
  cliSignInsOf(personId: string): Promise<ReadonlySet<string>>;
  endCliSignIn(personId: string, signIn: string): Promise<void>;
}

export interface SecurityEventsShown {
  events: SecurityEventView[];
  older?: string | undefined;
}

export interface CollaboratorSignIn extends SignedFrom {
  id: string;
  person: string;
  at: string;
  app?: string | undefined;
  newBrowser?: boolean | undefined;
  noLongerHere?: boolean | undefined;
}

export interface CollaboratorSignInsShown {
  signIns: CollaboratorSignIn[];
  older?: string | undefined;
}

const placeOf = (event: SecurityEvent): string => `${event.at}~${event.id}`;

function beforeFrom(given: string | undefined): EventsPage['before'] {
  if (given === undefined) return undefined;
  const [, at, id] = /^([^~]+)~(.+)$/.exec(given) ?? [];
  if (!at || !id || Number.isNaN(Date.parse(at))) throw Object.assign(new Error('That is not a place in this list; open the list again'), { status: 400 });
  return { at, id };
}

function onePage(found: SecurityEvent[]): { shown: SecurityEvent[]; older?: string } {
  const shown = found.slice(0, EVENTS_SHOWN);
  const last = shown.at(-1);
  return { shown, ...(found.length > EVENTS_SHOWN && last ? { older: placeOf(last) } : {}) };
}

export class SecurityEvents implements SecurityRecorder {
  private readonly store: Pick<AccountsStore, 'addSecurityEvent' | 'queueSecurityMail' | 'getUserById' | 'securityEventOf' | 'securityEventsOf' | 'signInsTo' | 'shares'>;

  constructor(private readonly deps: { db: Pick<Database, 'accounts' | 'transaction'>; now?: (() => Date) | undefined }) {
    this.store = deps.db.accounts;
  }

  async record(given: NewSecurityEvent | readonly NewSecurityEvent[], change?: (tx: Tx) => Promise<void | boolean>): Promise<boolean> {
    const events = [given].flat().map((event) => newSecurityEvent(event, this.deps.now?.() ?? new Date()));
    return this.deps.db.transaction(async (tx) => {
      if (await change?.(tx) === false) return false;
      for (const event of events) await this.write(event, tx);
      return true;
    });
  }

  async write(event: SecurityEvent, tx: Tx, told: { alreadyMailed: boolean } = { alreadyMailed: false }): Promise<void> {
    if (!told.alreadyMailed) {
      const email = (await this.store.getUserById(event.ownerId, tx))?.email ?? '';
      for (const [n, to] of mailedTo(event, email).entries()) {
        await this.store.queueSecurityMail({ id: `${event.id}:${n}`, ownerId: event.ownerId, to, event, attempts: 0, expiresAt: keptUntil(event.at) }, tx);
      }
    }
    await this.store.addSecurityEvent(event, tx);
  }

  private async emailOf(id: string): Promise<string | undefined> {
    return (await this.store.getUserById(id))?.email;
  }

  private async emailsOf(ids: Iterable<string>): Promise<Map<string, string | undefined>> {
    return new Map(await Promise.all([...new Set(ids)].map(async (id): Promise<[string, string | undefined]> => [id, await this.emailOf(id)])));
  }

  async cliSignInOf(ownerId: string, eventId: string): Promise<string | undefined> {
    return (await this.store.securityEventOf(ownerId, eventId))?.cli?.signIn;
  }

  async mine(ownerId: string, cliSignedIn: ReadonlySet<string>, before?: string): Promise<SecurityEventsShown> {
    const { shown, older } = onePage(await this.store.securityEventsOf(ownerId, { limit: EVENTS_SHOWN + 1, before: beforeFrom(before) }));
    const owners = await this.emailsOf(shown.flatMap((event) => (event.koala ? [event.koala.ownerId] : [])));
    return {
      events: shown.map((event) => eventView(event, { ownerId, cliSignedIn, koalaOwner: event.koala ? owners.get(event.koala.ownerId) : undefined })),
      ...(older ? { older } : {}),
    };
  }

  async collaboratorSignIns(instanceId: string, before?: string): Promise<CollaboratorSignInsShown> {
    const from = beforeFrom(before);
    const here = new Set((await this.store.shares({ instanceId })).map((share) => share.personId));
    const { shown, older } = onePage(await this.store.signInsTo(instanceId, { limit: EVENTS_SHOWN + 1, before: from }));
    const emails = await this.emailsOf(shown.map((event) => event.ownerId));
    return {
      signIns: shown.map((event) => ({
        id: event.id,
        person: emails.get(event.ownerId) ?? 'an account that is gone',
        at: event.at,
        ...(event.address ? { address: event.address } : {}),
        ...(event.device ? { device: event.device } : {}),
        ...(event.koala?.app ? { app: event.koala.app } : {}),
        ...(event.newBrowser ? { newBrowser: true } : {}),
        ...(here.has(event.ownerId) ? {} : { noLongerHere: true }),
      })),
      ...(older ? { older } : {}),
    };
  }
}
