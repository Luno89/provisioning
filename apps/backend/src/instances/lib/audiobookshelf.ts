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
}

export const audiobookshelfAccountOf = <A extends AudiobookshelfAccount>(accounts: readonly A[], email: string): A | undefined =>
  accounts.find((account) => account.username === email || account.email === email);
