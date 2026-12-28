import { afterEach, describe, expect, it } from 'vitest';
import { AppOAuthClientError, AppOAuthClients } from '../services/AppOAuthClients.js';
import type { RootAndInstance } from './root-with-an-instance.js';

export function appClientsBehaviour(open: () => Promise<RootAndInstance>): void {
  const roots: RootAndInstance[] = [];
  afterEach(async () => { await Promise.all(roots.splice(0).map((root) => root.close())); });

  const opened = async (): Promise<RootAndInstance> => {
    const root = await open();
    roots.push(root);
    return root;
  };

  describe('an instance\'s app clients against root\'s own routes', () => {
    it('registers an app\'s sign-in and API clients at root, moves the sign-in to a new address, and revokes them, root keeping exactly what the instance holds', async () => {
      const { instance, db, fetch } = await opened();
      const revoked: string[] = [];
      const clients = new AppOAuthClients(instance, { recordClientRevocation: async (clientId) => { revoked.push(clientId); } }, fetch);
      const shop = clients.info('dep-shop');

      const sso = await clients.create({ deploymentId: 'dep-shop', kind: 'app-sso', name: 'Shop sign-in', appType: 'odoo', hosts: ['https://shop-luno.koala.dev'], projectId: 'p-shop' });
      expect(sso).toMatchObject({ kind: 'app-sso', appType: 'odoo', redirectUris: ['https://shop-luno.koala.dev/auth_oauth/signin'], issuer: shop.issuer, tokenEndpoint: shop.tokenEndpoint });
      expect(await db.instances.getAppClient(sso.clientId)).toMatchObject({ projectId: 'p-shop' });
      const api = await clients.create({ deploymentId: 'dep-shop', kind: 'app-api', name: 'Zapier' });
      expect(api).toMatchObject({ kind: 'app-api', resource: shop.resource, issuer: shop.issuer });
      expect(api.clientSecret).not.toBe('');
      const other = await clients.create({ deploymentId: 'dep-blog', kind: 'app-api', name: 'CI' });

      expect(await clients.updateHosts(sso.clientId, ['https://shop.luno.koala.dev'], { projectId: 'p-shop' })).toMatchObject({ clientId: sso.clientId, redirectUris: ['https://shop.luno.koala.dev/auth_oauth/signin'] });
      expect(await db.instances.getAppClient(sso.clientId)).toMatchObject({ projectId: 'p-shop' });
      await clients.updateHosts(sso.clientId, ['https://shop.luno.koala.dev'], {});
      expect(await db.instances.getAppClient(sso.clientId)).not.toHaveProperty('projectId');
      await expect(clients.updateHosts(sso.clientId, ['https://shop-someone.koala.dev'], {})).rejects.toMatchObject({ status: 400, message: 'host "https://shop-someone.koala.dev" does not belong to luno.koala.dev' });
      await expect(clients.updateHosts(api.clientId, ['https://shop.luno.koala.dev'], {})).rejects.toBeInstanceOf(AppOAuthClientError);
      expect((await clients.list('dep-shop')).map((client) => client.clientId).sort()).toEqual([sso.clientId, api.clientId].sort());
      expect((await clients.list()).map((client) => client.clientId).sort()).toEqual([sso.clientId, api.clientId, other.clientId].sort());

      await clients.revoke(api.clientId);
      expect(revoked).toEqual([api.clientId]);
      await expect(clients.revoke(api.clientId)).rejects.toMatchObject({ status: 404, message: 'no such app OAuth client' });
      expect((await clients.list('dep-shop')).map((client) => client.clientId)).toEqual([sso.clientId]);

      await clients.revokeForDeployment('dep-shop');
      expect(revoked).toEqual([api.clientId, sso.clientId]);
      expect(await clients.list('dep-shop')).toEqual([]);
      expect((await db.instances.getAppClients(instance.instanceId)).map((client) => client.clientId)).toEqual([other.clientId]);
      expect(await db.instances.getAppClient(sso.clientId)).toBeUndefined();
    });

    it('has root send back-channel logouts to the app at its first address and the path the instance names, follows it to a new address, and forgets it once the app no longer hears one', async () => {
      const { instance, db, fetch } = await opened();
      const clients = new AppOAuthClients(instance, { recordClientRevocation: async () => undefined }, fetch);
      const sso = await clients.create({ deploymentId: 'dep-shop', kind: 'app-sso', name: 'Shop sign-in', appType: 'odoo', hosts: ['https://shop-luno.koala.dev', 'https://shop.luno.koala.dev'], backChannelPath: '/oauth/backchannel-logout' });
      expect(await db.instances.getAppClient(sso.clientId)).toMatchObject({ backchannelLogoutUri: 'https://shop-luno.koala.dev/oauth/backchannel-logout' });
      await clients.updateHosts(sso.clientId, ['https://shop.luno.koala.dev'], { backChannelPath: '/oauth/backchannel-logout' });
      expect(await db.instances.getAppClient(sso.clientId)).toMatchObject({ backchannelLogoutUri: 'https://shop.luno.koala.dev/oauth/backchannel-logout' });
      await clients.updateHosts(sso.clientId, ['https://shop.luno.koala.dev'], {});
      expect(await db.instances.getAppClient(sso.clientId)).not.toHaveProperty('backchannelLogoutUri');
      for (const wrong of ['oauth/logout', '//elsewhere.example/logout', 'https://elsewhere.example/logout']) {
        await expect(clients.updateHosts(sso.clientId, ['https://shop.luno.koala.dev'], { backChannelPath: wrong })).rejects.toMatchObject({ status: 400, message: 'send "backChannelPath" as a path of the app itself, starting with one "/", or leave it out' });
      }
    });

    it('lists the logouts root keeps trying to deliver to this instance\'s apps, and none of another\'s', async () => {
      const { instance, db, fetch } = await opened();
      const clients = new AppOAuthClients(instance, { recordClientRevocation: async () => undefined }, fetch);
      const sso = await clients.create({ deploymentId: 'dep-shop', kind: 'app-sso', name: 'Shop sign-in', appType: 'odoo', hosts: ['https://shop-luno.koala.dev'], backChannelPath: '/oauth/backchannel-logout' });
      expect(await clients.logoutsWaiting()).toEqual([]);
      await db.instances.enqueueLogout({ id: 'l1', clientId: sso.clientId, url: 'https://shop-luno.koala.dev/oauth/backchannel-logout', subject: 'gone-person', revokedAt: '2026-12-20T09:00:00.000Z', why: 'removed-from-app', appId: 'dep-shop' });
      await db.instances.enqueueLogout({ id: 'l2', clientId: 'app-sso-of-another', url: 'https://x.example/logout', subject: 'gone-person', revokedAt: '2026-12-20T09:00:00.000Z', why: 'signed-out-everywhere' });
      await db.instances.logoutFailed('l1', 'answered 502', '2026-12-20T09:01:00.000Z');
      await db.instances.logoutFailed('l2', 'answered 502', '2026-12-20T09:01:00.000Z');
      expect(await clients.logoutsWaiting()).toEqual([
        { app: 'dep-shop', name: 'Shop sign-in', why: 'removed-from-app', since: '2026-12-20T09:00:00.000Z', attempts: 1, lastError: 'answered 502', lastTriedAt: '2026-12-20T09:01:00.000Z' },
      ]);
    });

    it('is refused by root, saying why, when the instance does not show its credential', async () => {
      const { instance, fetch } = await opened();
      const clients = new AppOAuthClients({ ...instance, token: async () => 'not-the-credential' }, { recordClientRevocation: async () => undefined }, fetch);
      await expect(clients.list('dep-shop')).rejects.toMatchObject({ status: 401, message: 'unknown instance or credential' });
    });
  });
}
