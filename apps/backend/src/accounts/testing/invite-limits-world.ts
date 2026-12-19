import type { CollaboratorInvite, Database } from '../../platform/index.js';
import { principalOf } from '../../platform/lib/permissions.js';
import { ProjectInviteLimitsService } from '../services/ProjectInviteLimitsService.js';

export const INVITE_LIMITS_NOW = new Date('2026-10-26T12:00:00.000Z');
export const SHOP: CollaboratorInvite = { instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', role: 'collaborator' };

export async function inviteLimitsWorld<D extends Pick<Database, 'accounts'>>(db: D): Promise<{ db: D; service: ProjectInviteLimitsService }> {
  for (const user of [
    { id: 'ann', email: 'ann@example.com' },
    { id: 'root-admin', email: 'admin@example.com', roles: ['operator' as const] },
    { id: 'space-1', email: 'space-1@checks', space: { person: 'ann', checkRunId: 'c', scenarioId: 's', models: 'borrowed' as const, world: {} } },
  ]) await db.accounts.saveUser({ twoFactorEnabled: false, createdAt: 't', emailVerified: true, ...user });
  await db.accounts.saveInvite({ id: 'i1', codeHash: 'h1', createdBy: 'ann', createdAt: '2026-10-26T11:00:00.000Z', expiresAt: '2026-11-09T11:00:00.000Z', email: 'cy@example.com', project: SHOP });
  await db.accounts.saveInvite({ id: 'i2', codeHash: 'h2', createdBy: 'ann', createdAt: '2026-10-26T11:00:00.000Z', expiresAt: '2026-11-09T11:00:00.000Z', email: 'bo@example.com', project: SHOP, usedBy: 'bo', makesAccount: false });
  return { db, service: new ProjectInviteLimitsService({ store: db.accounts, principalFor: (user) => principalOf(user, { role: 'root' }), now: () => INVITE_LIMITS_NOW }) };
}
