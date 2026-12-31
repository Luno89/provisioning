import type { BearerSignIn, Database, UserMetadata } from '../../platform/index.js';
import { CLI_SIGN_IN_ENDED, cliRefusal } from '../lib/oidc.js';
import type { CheckedCliToken, RootSignIn } from './RootSignIn.js';
import type { EdgeRevocations } from './EdgeRevocations.js';

export interface CliBearersDeps {
  tokens: Pick<RootSignIn, 'checkCliToken'>;
  accounts: Pick<Database['accounts'], 'getUserById' | 'savePersonFromRoot'>;
  revocations: Pick<EdgeRevocations, 'userRevokedAt' | 'signInEnded'>;
  ownerId: string | undefined;
}

export class CliBearers {
  constructor(private readonly deps: CliBearersDeps) {}

  async signIn(token: string): Promise<BearerSignIn> {
    const checked = await this.deps.tokens.checkCliToken(token);
    if (typeof checked === 'string') return { refused: checked };
    if (await this.deps.revocations.signInEnded(checked.signIn)) return { refused: CLI_SIGN_IN_ENDED };
    const revokedAt = await this.deps.revocations.userRevokedAt(checked.personId);
    if (revokedAt > 0 && checked.issuedAtMs <= revokedAt) return { refused: 'This token was issued before your sessions were revoked.' };
    const refused = cliRefusal(this.deps.ownerId, checked.personId, checked.claims);
    if (refused) return { refused };
    const user = await this.personHere(checked);
    if (!user) return { refused: 'you are not on this Koala' };
    return { user, principal: { kind: 'person', id: checked.personId, claims: checked.claims } };
  }

  private async personHere({ personId, email, issuedAtMs }: CheckedCliToken): Promise<UserMetadata | undefined> {
    const held = await this.deps.accounts.getUserById(personId);
    if (held?.email !== email && !held?.removal) await this.deps.accounts.savePersonFromRoot({ id: personId, email }, new Date(issuedAtMs).toISOString());
    const now = held?.email === email ? held : await this.deps.accounts.getUserById(personId);
    return now?.removal ? undefined : now;
  }
}
