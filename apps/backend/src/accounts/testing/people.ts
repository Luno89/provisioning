import type { Database, MailMessage, Share } from '../../platform/index.js';
import { principalOf } from '../../platform/lib/permissions.js';
import { People, type AppOnKoala, type PeopleChange } from '../services/People.js';

export const ROOT_URL = 'https://koala.example.com';

export interface PeopleAtRoot {
  people: People;
  sent: { to: string; message: MailMessage }[];
  removed: { share: Share; at: string }[];
  narrowed: { share: Share; at: string }[];
  changes: PeopleChange[];
}

export function peopleAtRoot(db: Pick<Database, 'accounts'>, how: { mail?: 'sends' | 'none' | 'fails'; now?: Date; apps?: Readonly<Record<string, readonly AppOnKoala[]>> } = {}): PeopleAtRoot {
  const sent: PeopleAtRoot['sent'] = [];
  const removed: PeopleAtRoot['removed'] = [];
  const narrowed: PeopleAtRoot['narrowed'] = [];
  const changes: PeopleChange[] = [];
  const mail = how.mail ?? 'sends';
  const people = new People({
    store: db.accounts,
    principalFor: (user) => principalOf(user, { role: 'root' }),
    mail: mail === 'none' ? undefined : {
      available: () => ({ ok: true }),
      toAddress: async (to, message) => {
        if (mail === 'fails') throw new Error('the mail server refused it');
        sent.push({ to, message });
      },
    },
    provider: {
      removedFrom: async (share, at) => { removed.push({ share, at }); },
      narrowed: async (share, at) => { narrowed.push({ share, at }); },
      appsOn: async (instanceId) => [...(how.apps?.[instanceId] ?? [])],
    },
    changed: (change) => { changes.push(change); },
    rootUrl: ROOT_URL,
    ...(how.now ? { now: () => how.now! } : {}),
  });
  return { people, sent, removed, narrowed, changes };
}

export const joinCodeIn = (text: string): string => /\/#\/join\?code=([\w-]+)/.exec(text)![1]!;
