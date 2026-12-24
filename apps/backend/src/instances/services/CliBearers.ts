import type { BearerSignIn, Database } from '../../platform/index.js';
import type { RootSignIn } from './RootSignIn.js';
import type { EdgeRevocations } from './EdgeRevocations.js';

export interface CliBearersDeps {
  tokens: Pick<RootSignIn, 'checkCliToken'>;
  accounts: Pick<Database['accounts'], 'getUserById' | 'saveUser'>;
  revocations: Pick<EdgeRevocations, 'userRevokedAt'>;
}

// A Koala token the CLI took from root is a snapshot: it carries the person's claims
// for this Koala exactly as root held them when it issued the token. The instance
// takes the token the way it takes a machine's (root's keys, its own audience, the
// time), refuses it if it was issued before the person's latest revocation, and
// signs the person in to the instance the first time their CLI asks — the way the
// browser's first sign-in does — so a collaborator who never opened the web is in.
export class CliBearers {
  constructor(private readonly deps: CliBearersDeps) {}

  async signIn(token: string): Promise<BearerSignIn> {
    const checked = await this.deps.tokens.checkCliToken(token);
    if (typeof checked === 'string') return { refused: checked };
    const revokedAt = await this.deps.revocations.userRevokedAt(checked.personId);
    if (revokedAt > 0 && checked.issuedAtMs <= revokedAt) return { refused: 'This token was issued before your sessions were revoked.' };
    const existing = await this.deps.accounts.getUserById(checked.personId);
    if (existing?.removal) return { refused: `${checked.personId} is not on this Koala` };
    const seeded = { twoFactorEnabled: false, createdAt: new Date(checked.issuedAtMs).toISOString() };
    await this.deps.accounts.saveUser({
      ...(existing ?? seeded),
      id: checked.personId,
      email: checked.email,
      emailVerified: true,
    } as never);
    const user = existing ?? { ...seeded, id: checked.personId, email: checked.email, emailVerified: true } as never;
    return { user, principal: { kind: 'person', id: checked.personId, claims: checked.claims } };
  }
}
