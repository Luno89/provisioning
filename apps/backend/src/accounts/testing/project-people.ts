import type { Database, MailMessage, ProjectMember } from '../../platform/index.js';
import { principalOf } from '../../platform/lib/permissions.js';
import { ProjectPeople, type PeopleChange } from '../services/ProjectPeople.js';

export const ROOT_URL = 'https://koala.example.com';

export interface PeopleAtRoot {
  people: ProjectPeople;
  sent: { to: string; message: MailMessage }[];
  removed: { member: ProjectMember; at: string }[];
  narrowed: { member: ProjectMember; at: string }[];
  changes: PeopleChange[];
}

export function peopleAtRoot(db: Pick<Database, 'accounts'>, how: { mail?: 'sends' | 'none' | 'fails'; now?: Date } = {}): PeopleAtRoot {
  const sent: PeopleAtRoot['sent'] = [];
  const removed: PeopleAtRoot['removed'] = [];
  const narrowed: PeopleAtRoot['narrowed'] = [];
  const changes: PeopleChange[] = [];
  const mail = how.mail ?? 'sends';
  const people = new ProjectPeople({
    store: db.accounts,
    principalFor: (user) => principalOf(user, { role: 'root' }),
    mail: mail === 'none' ? undefined : {
      available: () => ({ ok: true }),
      toAddress: async (to, message) => {
        if (mail === 'fails') throw new Error('the mail server refused it');
        sent.push({ to, message });
      },
    },
    removed: async (member, at) => { removed.push({ member, at }); },
    narrowed: async (member, at) => { narrowed.push({ member, at }); },
    changed: (change) => { changes.push(change); },
    rootUrl: ROOT_URL,
    ...(how.now ? { now: () => how.now! } : {}),
  });
  return { people, sent, removed, narrowed, changes };
}

export const joinCodeIn = (text: string): string => /\/#\/join\?code=([\w-]+)/.exec(text)![1]!;
