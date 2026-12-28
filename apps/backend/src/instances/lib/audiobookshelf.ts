const TYPES_BY_RANK = ['admin', 'user', 'guest'] as const;

export type AudiobookshelfType = (typeof TYPES_BY_RANK)[number];

export function audiobookshelfTypeOf(groups: string | readonly string[]): AudiobookshelfType | undefined {
  const named = (typeof groups === 'string' ? [groups] : groups).map((group) => group.toLowerCase());
  return TYPES_BY_RANK.find((type) => named.includes(type));
}

export interface AudiobookshelfAccount {
  id: string;
  username: string;
  email?: string | null | undefined;
  hasOpenIDLink: boolean;
  isActive: boolean;
}

export interface AudiobookshelfPerson {
  emails: readonly string[];
  account?: string | undefined;
  everyEmailKept?: true | undefined;
  sharedEmails?: readonly string[] | undefined;
  othersAccounts?: readonly string[] | undefined;
}

export type AudiobookshelfDoing = 'close' | 'admit' | 'remove';

export type AudiobookshelfMatch<A> = { account: A } | { none: true } | { unsure: string[] } | { undecided: string[] };

const isUnder = (account: AudiobookshelfAccount, emails: readonly string[]): boolean => {
  const names = [account.username, account.email ?? account.username].map((name) => name.toLowerCase());
  return emails.some((email) => names.includes(email.toLowerCase()));
};

const nameOf = (account: AudiobookshelfAccount): string => account.email ?? account.username;

const mayBeTheirs = (stranger: AudiobookshelfAccount, person: AudiobookshelfPerson, doing: AudiobookshelfDoing): boolean => {
  if (stranger.isActive && doing !== 'admit') return true;
  return doing !== 'close' && !person.everyEmailKept;
};

export function audiobookshelfAccountOf<A extends AudiobookshelfAccount>(accounts: readonly A[], person: AudiobookshelfPerson, known: readonly string[], doing: AudiobookshelfDoing): AudiobookshelfMatch<A> {
  const recorded = accounts.find((entry) => entry.id === person.account);
  if (recorded) return { account: recorded };
  const throughRoot = accounts.filter((entry) => entry.hasOpenIDLink && !person.othersAccounts?.includes(entry.id));
  const [account, ...others] = throughRoot.filter((entry) => isUnder(entry, person.emails));
  if (account) {
    return others.length === 0 && !isUnder(account, person.sharedEmails ?? []) ? { account } : { undecided: [account, ...others].map(nameOf) };
  }
  const strangers = throughRoot.filter((entry) => !isUnder(entry, known) && mayBeTheirs(entry, person, doing));
  return strangers.length === 0 ? { none: true } : { unsure: strangers.map(nameOf) };
}
