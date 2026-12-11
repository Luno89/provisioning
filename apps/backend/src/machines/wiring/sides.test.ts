import { describe, expect, it } from 'vitest';
import { roleFromEnv } from '../../platform/lib/platform-role.js';
import type { Database } from '../../platform/lib/db-interface.js';
import { generateIdentityKey, identityKeysFrom, publicKeyPem } from '../../instances/lib/identity-token.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { machineClusterId } from '../lib/machine-clusters.js';
import { machineSides, type MachineSidesDeps } from './sides.js';
import { http, HttpResponse, interceptHttp } from '@koala/engine-core/testing/http';

const instanceRole = () => roleFromEnv({
  ROLE: 'instance',
  INSTANCE_ID: 'inst-1',
  INSTANCE_OWNER_ID: 'bo',
  ROOT_URL: 'https://root.example.com',
  ROOT_PUBLIC_KEYS: publicKeyPem(identityKeysFrom(generateIdentityKey()).publicKey),
});

interceptHttp(http.all('https://root.example.com/*', () => HttpResponse.json([])));

describe('an instance\'s machine side', () => {
  it('refuses to be wired without a token for root, saying why, rather than call root with an empty one', () => {
    const deps = {
      role: instanceRole(),
      db: {} as Database,
      io: { of: () => undefined, to: () => undefined },
      dataKey: 'key',
      publicUrl: 'https://bo.example.com',
      mesh: { createPreAuthKey: async () => ({ key: 'k' }), removeNode: async () => undefined },
      devices: {},
      projects: {},
      instances: () => undefined,
      dependencies: { whenAnswering: () => undefined },
    } as unknown as MachineSidesDeps;
    expect(() => machineSides(deps)).toThrow('an instance reaches its owner\'s machines through root with a token for root, and this instance was given none');
  });

  it('shows offline, as it starts, the cluster of each machine that is not connected, and leaves a connected one as it was', async () => {
    const db = memoryDatabase();
    for (const deviceId of ['desk', 'laptop']) await db.infrastructure.saveCluster({ id: machineClusterId(deviceId), name: deviceId, machineId: deviceId, status: 'healthy', ownerId: 'bo', createdAt: 'then' });
    let told!: () => void;
    const ownerTold = new Promise<void>((done) => { told = done; });
    const deps = {
      role: instanceRole(),
      db,
      io: { of: () => undefined, to: () => ({ emit: () => { told(); } }) },
      dataKey: 'key',
      publicUrl: 'https://bo.example.com',
      mesh: { createPreAuthKey: async () => ({ key: 'k' }), removeNode: async () => undefined },
      devices: { status: (deviceId: string) => ({ online: deviceId === 'laptop' }) },
      projects: {},
      rootToken: async () => 'token-for-root',
      instances: () => undefined,
      dependencies: { whenAnswering: () => undefined },
    } as unknown as MachineSidesDeps;
    const sides = machineSides(deps);
    await ownerTold;
    await sides.syncMachines?.();
    const clusters = await db.infrastructure.getClusters();
    expect(clusters.map((cluster) => [cluster.id, cluster.status]).sort()).toEqual([['machine-desk', 'offline'], ['machine-laptop', 'healthy']]);
  });
});
