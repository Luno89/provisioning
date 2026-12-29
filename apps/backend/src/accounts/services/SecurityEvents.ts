import { randomUUID } from 'node:crypto';
import { eventView, keptUntil, mailedTo, type NewSecurityEvent, type SecurityEvent, type SecurityEventView, type SignedFrom } from '../lib/security-events.js';
import type { AccountsStore, EventsPage } from '../store.js';

export const EVENTS_SHOWN = 50;

export interface SecurityRecorder {
  record(event: NewSecurityEvent, told?: { alreadyMailed: boolean }): Promise<void>;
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
  constructor(private readonly deps: {
    store: Pick<AccountsStore, 'addSecurityEvent' | 'queueSecurityMail' | 'getUserById' | 'securityEventsOf' | 'signInsTo' | 'shares'>;
    now?: (() => Date) | undefined;
  }) {}

  async record(given: NewSecurityEvent, told: { alreadyMailed: boolean } = { alreadyMailed: false }): Promise<void> {
    const { store } = this.deps;
    const event: SecurityEvent = { id: randomUUID(), at: (this.deps.now?.() ?? new Date()).toISOString(), ...given };
    if (!told.alreadyMailed) {
      const email = await this.emailOf(event.ownerId) ?? '';
      for (const [n, to] of mailedTo(event, email).entries()) {
        await store.queueSecurityMail({ id: `${event.id}:${n}`, ownerId: event.ownerId, to, event, attempts: 0, expiresAt: keptUntil(event.at) });
      }
    }
    await store.addSecurityEvent(event);
  }

  private async emailOf(id: string): Promise<string | undefined> {
    return (await this.deps.store.getUserById(id))?.email;
  }

  private async emailsOf(ids: Iterable<string>): Promise<Map<string, string | undefined>> {
    return new Map(await Promise.all([...new Set(ids)].map(async (id): Promise<[string, string | undefined]> => [id, await this.emailOf(id)])));
  }

  async mine(ownerId: string, before?: string): Promise<SecurityEventsShown> {
    const { shown, older } = onePage(await this.deps.store.securityEventsOf(ownerId, { limit: EVENTS_SHOWN + 1, before: beforeFrom(before) }));
    const owners = await this.emailsOf(shown.flatMap((event) => (event.koala ? [event.koala.ownerId] : [])));
    return {
      events: shown.map((event) => eventView(event, { ownerId, koalaOwner: event.koala ? owners.get(event.koala.ownerId) : undefined })),
      ...(older ? { older } : {}),
    };
  }

  async collaboratorSignIns(instanceId: string, before?: string): Promise<CollaboratorSignInsShown> {
    const from = beforeFrom(before);
    const people = [...new Set((await this.deps.store.shares({ instanceId })).map((share) => share.personId))];
    const { shown, older } = onePage(await this.deps.store.signInsTo(instanceId, people, { limit: EVENTS_SHOWN + 1, before: from }));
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
      })),
      ...(older ? { older } : {}),
    };
  }
}
