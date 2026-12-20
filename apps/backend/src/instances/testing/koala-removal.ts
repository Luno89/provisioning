import { expect } from 'vitest';
import type { Database } from '../../platform/index.js';

const at = '2026-12-20T00:00:00.000Z';

export const koalaOf = (owner: string): string => `instance-${owner}`;

const clientsOf = (owner: string): string[] => [koalaOf(owner), `app-${owner}`];

export const EVERYTHING_AT_A_KOALA = { instances: 1, appOAuthClients: 1, oidcArtifacts: 4, logoutDeliveries: 2, shares: 1, invites: 2 };

export async function koalaWithPeople(db: Pick<Database, 'instances' | 'accounts'>, owner: string): Promise<void> {
  await db.instances.saveInstance({ id: koalaOf(owner), ownerId: owner, name: `inst${owner.replace(/\W/g, '')}`, url: '', createdAt: at, updatedAt: at } as never);
  await db.instances.saveAppClient({ clientId: `app-${owner}`, instanceId: koalaOf(owner), ownerId: owner, deploymentId: 'dep-shop', kind: 'app-sso', name: 'shop', createdAt: at } as never);
  for (const client of clientsOf(owner)) {
    await db.instances.oidcUpsert('Grant', `grant-${client}`, { jti: `grant-${client}`, accountId: 'friend', clientId: client });
    await db.instances.oidcUpsert('RefreshToken', `refresh-${client}`, { jti: `refresh-${client}`, grantId: `grant-${client}`, accountId: 'friend', clientId: client });
    await db.instances.enqueueLogout({ id: `logout-${client}`, clientId: client, url: `https://${client}.example/logout`, subject: 'friend', revokedAt: at, why: 'removed-from-app' });
  }
  await db.accounts.saveInvite({ id: `app-invite-${owner}`, codeHash: `app-${owner}`, createdBy: owner, createdAt: at, expiresAt: '2099-01-01T00:00:00.000Z', email: 'friend@example.com', app: { instanceId: koalaOf(owner), app: 'dep-shop', name: 'shop', as: 'user' } });
  expect(await db.accounts.joinByInvite(`app-${owner}`, 'friend', at)).toBe(true);
  await db.accounts.saveInvite({ id: `project-invite-${owner}`, codeHash: `project-${owner}`, createdBy: owner, createdAt: at, expiresAt: '2099-01-01T00:00:00.000Z', email: 'other@example.com', project: { instanceId: koalaOf(owner), projectId: 'p1', name: 'P1', role: 'collaborator' } });
}

export async function whatPointsAt(db: Pick<Database, 'instances' | 'accounts'>, owner: string): Promise<Record<string, number>> {
  const koala = koalaOf(owner);
  const found: Record<string, number> = {};
  const count = (name: string, n: number) => {
    if (n) found[name] = (found[name] ?? 0) + n;
  };
  count('instances', (await db.instances.getInstances()).filter((instance) => instance.id === koala).length);
  count('appOAuthClients', (await db.instances.getAppClients(koala)).length);
  for (const client of clientsOf(owner)) {
    count('oidcArtifacts', (await db.instances.oidcFind('Grant', `grant-${client}`)) ? 1 : 0);
    count('oidcArtifacts', (await db.instances.oidcFind('RefreshToken', `refresh-${client}`)) ? 1 : 0);
  }
  count('logoutDeliveries', (await db.instances.pendingLogouts()).filter((logout) => clientsOf(owner).includes(logout.clientId)).length);
  count('shares', (await db.accounts.shares({ instanceId: koala })).length);
  count('invites', (await db.accounts.getInvites()).filter((invite) => (invite.project && 'instanceId' in invite.project ? invite.project.instanceId : invite.app?.instanceId) === koala).length);
  return found;
}
