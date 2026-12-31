import type { AccessRevoked, Database } from '../../platform/index.js';
import { EDGE_REVOCATION_TTL_SECONDS } from '../lib/edge-auth.js';

export class EdgeRevocations {
  constructor(
    private readonly db: Pick<Database, 'instances'>,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async recordUserRevocation(event: AccessRevoked): Promise<void> {
    const at = Date.parse(event.at) || this.now();
    await this.db.instances.oidcUpsert('EdgeRevokedUser', event.personId, { at: Math.max(at, await this.userRevokedAt(event.personId)) }, EDGE_REVOCATION_TTL_SECONDS);
  }

  async recordClientRevocation(clientId: string): Promise<void> {
    await this.db.instances.oidcUpsert('EdgeRevokedClient', clientId, { at: this.now() }, EDGE_REVOCATION_TTL_SECONDS);
  }

  async recordSignInEnded(signIn: string): Promise<void> {
    await this.db.instances.oidcUpsert('EdgeEndedSignIn', signIn, { at: this.now() }, EDGE_REVOCATION_TTL_SECONDS);
  }

  async signInEnded(signIn: string): Promise<boolean> {
    return (await this.db.instances.oidcFind('EdgeEndedSignIn', signIn)) !== undefined;
  }

  async isClientRevoked(clientId: string): Promise<boolean> {
    return (await this.db.instances.oidcFind('EdgeRevokedClient', clientId)) !== undefined;
  }

  async userRevokedAt(personId: string): Promise<number> {
    const record = await this.db.instances.oidcFind('EdgeRevokedUser', personId);
    const at = typeof record?.at === 'number' ? record.at : 0;
    return Number.isFinite(at) ? at : 0;
  }
}
