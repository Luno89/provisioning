import { afterEach, describe, expect, it } from 'vitest';
import { principalOf } from '../../platform/index.js';
import { testDatabase, TEST_DATA_KEY } from '../../platform/lib/test-database.js';
import { DependencyStates } from '../../platform/services/DependencyStates.js';
import { TEST_USER } from '../../platform/routes/test-harness.js';
import { RevokeAppClientsActivity } from '../../activities/AppSignInActivities.js';
import { rootWithAnInstance, type RootWithAnInstance } from '../testing/root-with-an-instance.js';
import { EdgeAuthService } from '../services/EdgeAuthService.js';
import { instanceAppSignIn } from './sign-in.js';

const roots: RootWithAnInstance[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => root.close())); });

const CLAIMS = { role: 'instance' as const, instanceOwnerId: TEST_USER.id };
const SHOP_HOST = 'shop-luno.koala.dev';

describe('an app removed by the cluster worker', () => {
  it('has its clients revoked at root and its tokens refused at the instance\'s edge at once', async () => {
    const root = await rootWithAnInstance();
    roots.push(root);
    const db = await testDatabase();
    await db.infrastructure.saveDeployment({
      id: 'dep-shop', name: 'shop', appType: 'odoo', clusterId: 'machine-desk', ownerId: TEST_USER.id, strategy: 'helm', status: 'running',
      isExposedPublicly: true, publicHostname: SHOP_HOST, publicExposureUrl: `https://${SHOP_HOST}`,
    });
    const { clients, signIn } = instanceAppSignIn({
      rootUrl: root.instance.rootUrl, instanceId: root.instance.instanceId, token: root.instance.token, db, dataKey: TEST_DATA_KEY,
      dependency: new DependencyStates({ process: 'worker-cluster', described: ['root'], log: () => undefined }),
    });
    const api = await clients.create({ deploymentId: 'dep-shop', kind: 'app-api', name: 'Zapier' });
    const edge = new EdgeAuthService({
      db, sessionSecret: 'edge-test-session-key-at-least-32-chars', dataKey: TEST_DATA_KEY, publicUrl: 'https://luno.koala.dev', claims: CLAIMS,
      appTokens: {
        checkAppToken: async (_token, deploymentId) => ({
          clientId: api.clientId, ownerId: TEST_USER.id, email: TEST_USER.email, name: 'luno', deploymentId,
          claims: principalOf({ id: TEST_USER.id }, CLAIMS).claims, issuedAtMs: Date.now(),
        }),
      },
    });
    const call = { host: SHOP_HOST, uri: '/jsonrpc', proto: 'https', method: 'POST', authorization: 'Bearer issued-to-zapier' };
    expect(await edge.checkForwardAuth(call)).toMatchObject({ kind: 'allow' });

    await RevokeAppClientsActivity({ deploymentRecordId: 'dep-shop' }, signIn);

    expect(await clients.list('dep-shop')).toEqual([]);
    expect(await edge.checkForwardAuth(call)).toEqual({ kind: 'deny', status: 401, error: 'This OAuth client was revoked.' });
  });
});
