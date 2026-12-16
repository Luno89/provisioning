import { describe, expect, it } from 'vitest';
import { MACHINE_MODELS_CHANGED, MACHINE_MODELS_LIST, MACHINE_MODELS_REMOVE } from '@koala/engine-core/downloaded-models';
import { roleFromEnv } from '../../platform/lib/platform-role.js';
import type { Database } from '../../platform/lib/db-interface.js';
import { asPerson } from '../../platform/lib/permissions.js';
import { generateIdentityKey, identityKeysFrom, publicKeyPem } from '../../instances/lib/identity-token.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { computeModelFolderName } from '../../models/index.js';
import { userRoom } from '../../engine-host/temporal/stream-worker.js';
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

  it('reads deployments when listing and removing a machine\'s downloaded models, and tells the owner when a model is removed', async () => {
    const db = memoryDatabase();
    await db.infrastructure.saveDeploymentInfo({
      id: 'dep-vllm', name: 'chat-llm', clusterId: machineClusterId('laptop'), strategy: 'native', appType: 'vllm',
      ownerId: 'bo', status: 'running', vllmModel: 'Qwen/Qwen3-8B',
    });
    const inUseFolder = computeModelFolderName('Qwen/Qwen3-8B');
    const emitted: Array<{ room: string; event: string; payload: unknown }> = [];
    const deps = {
      role: instanceRole(),
      db,
      io: {
        of: () => undefined,
        to: (room: string) => ({ emit: (event: string, payload: unknown) => { emitted.push({ room, event, payload }); } }),
      },
      dataKey: 'key',
      publicUrl: 'https://bo.example.com',
      mesh: { createPreAuthKey: async () => ({ key: 'k' }), removeNode: async () => undefined },
      devices: {
        status: () => ({ online: true }),
        drop: () => undefined,
        ask: async (_deviceId: string, _ownerId: string, event: string) => {
          if (event === MACHINE_MODELS_LIST) {
            return {
              ok: true,
              models: [
                { cache: 'vllm-model-cache', folder: inUseFolder, sizeBytes: 1000, complete: true, modifiedAt: '2026-12-16T00:00:00.000Z' },
                { cache: 'vllm-model-cache', folder: 'unused-model', sizeBytes: 500, complete: true, modifiedAt: '2026-12-16T00:00:00.000Z' },
              ],
            };
          }
          if (event === MACHINE_MODELS_REMOVE) return { ok: true, removed: true };
          throw new Error(`unexpected device ask ${event}`);
        },
      },
      projects: {},
      rootToken: async () => 'token-for-root',
      instances: () => undefined,
      dependencies: { whenAnswering: () => undefined },
    } as unknown as MachineSidesDeps;
    const sides = machineSides(deps);
    await sides.syncMachines?.();
    await db.machines.saveLocalAgentDevice({ id: 'laptop', ownerId: 'bo', name: 'laptop', tokenHash: 'hash', createdAt: 'then' } as never);

    const listed = await sides.machines.listDownloadedModels(asPerson('bo'), 'laptop');
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.value.models.find((m) => m.folder === inUseFolder)?.usedBy).toEqual([{ id: 'dep-vllm', name: 'chat-llm', appType: 'vllm', model: 'Qwen/Qwen3-8B' }]);
    }

    const blocked = await sides.machines.removeDownloadedModel(asPerson('bo'), 'laptop', 'vllm-model-cache', inUseFolder);
    expect(blocked).toMatchObject({ ok: false, status: 409 });

    const removed = await sides.machines.removeDownloadedModel(asPerson('bo'), 'laptop', 'vllm-model-cache', 'unused-model');
    expect(removed).toEqual({ ok: true, value: { removed: true } });
    expect(emitted).toContainEqual({ room: userRoom('bo'), event: MACHINE_MODELS_CHANGED, payload: { deviceId: 'laptop' } });
  });
});
