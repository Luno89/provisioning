import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { testMinioEnv } from './files/testing/real-minio.js';
import { workerWorld } from './platform/testing/worker-world.js';
import { startRole } from './platform/testing/roles-on-loopback.js';
import { testKeyEnv, testIdentityKey } from './platform/testing/keys.js';

const { env, mongoUri, rootKey } = await workerWorld();
const away = 'http://127.0.0.1:1';

const instance: Record<string, string> = {
  NODE_ENV: 'development', ...testKeyEnv('port-taken'), ROLE: 'instance', MONGO_URI: mongoUri,
  TEMPORAL_CONNECTION_ADDRESS: inject('temporalTlsAddress'), TEMPORAL_NAMESPACE: env.namespace ?? 'default', TEMPORAL_TLS_CA: inject('temporalCa'), TERRAFORM_STATE: 'local',
  INSTANCE_ID: 'inst-1', INSTANCE_OWNER_ID: 'owner-1', ROOT_URL: away, ROOT_PUBLIC_KEYS: rootKey, INSTANCE_CLIENT_KEY: testIdentityKey(), INSTANCE_REGISTRATION_TOKEN: 'code', KOALA_RELEASE_REVISION: '1', POD_NAME: 'luno-backend-7d9f-abcde', POD_NAMESPACE: 'luno',
  ...testMinioEnv(),
};

const holder = http.createServer((_req, res) => { res.writeHead(503, { 'content-type': 'text/plain' }).end('this port is held by something that is not Koala'); });
await new Promise<void>((listening) => { holder.listen(0, listening); });
afterAll(() => new Promise((closed) => { holder.closeAllConnections(); holder.close(closed); }));

describe('a backend started on a port something else holds', () => {
  it('stops rather than staying up without serving, naming the port and what to do about it', async () => {
    const { port } = holder.address() as AddressInfo;

    const starting = startRole('backend-on-a-taken-port', instance, port);

    await expect(starting).rejects.toThrow(/^backend-on-a-taken-port exited \(1\) before it answered:/);
    await expect(starting).rejects.toThrow(`Port ${port} is already in use by another process. Stop what holds it, or run npm run dev:reset.`);
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('this port is held by something that is not Koala');
  });
});
