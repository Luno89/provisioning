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
}

export type AudiobookshelfMatch<A> = { account: A } | { none: true } | { unsure: string[] };

const isUnder = (account: AudiobookshelfAccount, email: string): boolean => account.username === email || account.email === email;

export function audiobookshelfAccountOf<A extends AudiobookshelfAccount>(accounts: readonly A[], email: string, known: readonly string[]): AudiobookshelfMatch<A> {
  const account = accounts.find((entry) => isUnder(entry, email));
  if (account) return { account };
  const strangers = accounts.filter((entry) => entry.hasOpenIDLink && !known.some((knownEmail) => isUnder(entry, knownEmail)));
  return strangers.length === 0 ? { none: true } : { unsure: strangers.map((entry) => entry.email ?? entry.username) };
}
