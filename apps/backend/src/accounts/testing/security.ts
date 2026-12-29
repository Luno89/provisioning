import type { Database, UserMetadata } from '../../platform/index.js';
import { NO_TX } from '../../platform/lib/transaction.js';
import type { NewSecurityEvent } from '../lib/security-events.js';
import type { OwedEvent, OwedEvents } from '../services/owed-events.js';
import { SecurityEvents, type SecurityRecorder } from '../services/SecurityEvents.js';
import { SecurityHappenings, type SecurityHappening } from '../services/SecurityHappenings.js';

export const personWith = (id: string): UserMetadata => ({ id, email: `${id}@example.com`, twoFactorEnabled: false, emailVerified: true, createdAt: 't' });

export const FROM_FIREFOX = { address: '203.0.113.4', device: 'Firefox on Linux' };

export function securityOver(db: Pick<Database, 'accounts' | 'transaction'>): { security: SecurityEvents; happenings: SecurityHappenings } {
  const security = new SecurityEvents({ db });
  const kept = new Map<string, OwedEvent>();
  const owed: OwedEvents = {
    all: async () => [...kept.values()],
    keep: async (event) => { kept.set(event.event.id, event); },
    drop: async (id) => { kept.delete(id); },
  };
  return { security, happenings: new SecurityHappenings({ db, events: security, owed, log: () => undefined }) };
}

export interface HeardSecurity {
  recorded: NewSecurityEvent[];
  happened: Array<NewSecurityEvent & { alreadyMailed?: boolean }>;
  nextHappened(): Promise<void>;
  security: SecurityRecorder;
  happenings: SecurityHappening;
}

export function heardSecurity(): HeardSecurity {
  const recorded: HeardSecurity['recorded'] = [];
  const happened: HeardSecurity['happened'] = [];
  let heard: (() => void) | undefined;
  return {
    recorded,
    happened,
    nextHappened: () => new Promise<void>((resolve) => { heard = resolve; }),
    security: {
      record: async (events, change) => {
        if (await change?.(NO_TX) === false) return false;
        recorded.push(...[events].flat());
        return true;
      },
    },
    happenings: {
      happened: async (event, told) => {
        happened.push({ ...event, ...(told?.alreadyMailed ? { alreadyMailed: true } : {}) });
        heard?.();
      },
    },
  };
}
