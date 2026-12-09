import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, it, expect, inject, vi } from 'vitest';
import { ModelService } from './ModelService.js';
import { testDatabase } from '../../platform/lib/test-database.js';
import type { MongoDB } from '../../platform/lib/mongo-db.js';
import type { ClusterMetadata, DeploymentMetadata, ModelEndpointMetadata, UserMetadata } from '../../platform/lib/types.js';
import { encryptValue, nodeProcesses, nodeStreams } from '../../platform/index.js';
import { ClusterAccess, sharedClusterProxy } from '../../infrastructure/index.js';
import { CLUSTER_TOOL_PATHS } from '../../infrastructure/index.js';
import { testNamespaces } from '../../infrastructure/testing/test-namespaces.js';
import { untilRolledOut } from '../../infrastructure/testing/rolled-out.js';

/**
 * An account that registers a gateway gets one endpoint row PER MODEL — an OpenRouter key is
 * several hundred. That is the case the account default exists for: with more than one endpoint
 * `resolveBaseUrl` has nothing to fall back on, so every pack naming no engine fails outright.
 */
const gatewayEndpoints = (ownerId: string, count: number): ModelEndpointMetadata[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `openrouter-${i}`,
    ownerId,
    name: `OpenRouter · vendor/model-${i}`,
    baseUrl: 'https://openrouter.ai/api/v1',
    model: `vendor/model-${i}`,
    createdAt: new Date().toISOString(),
  }));

const build = async (endpoints: ModelEndpointMetadata[], user?: Partial<UserMetadata>) => {
  const db = await testDatabase();
  for (const e of endpoints) await db.models.saveModelEndpoint(e);
  await db.accounts.saveUser({
    id: 'u1', email: 'u@example.com', emailVerified: true,
    createdAt: new Date().toISOString(), ...user,
  } as UserMetadata);

  const apps = { getAll: async () => [] } as never;
  const stub = {} as never;
  return new ModelService(db, apps, stub, stub, { read: async () => undefined }, 'master-key');
};

describe('the engine a run reaches', () => {
  it('refuses to guess among many endpoints when nothing names one', async () => {
    const models = await build(gatewayEndpoints('u1', 425));
    await expect(models.resolveBaseUrl('u1')).rejects.toThrow(/425 endpoints and nothing named one/);
  });

  it('names all three settings that would fix it, so the message is actionable', async () => {
    const models = await build(gatewayEndpoints('u1', 425));
    await expect(models.resolveBaseUrl('u1')).rejects.toThrow(/default model for the account/);
    await expect(models.resolveBaseUrl('u1')).rejects.toThrow(/model\.endpointId/);
  });

  it('runs on the account default when the pack names no engine', async () => {
    const models = await build(gatewayEndpoints('u1', 425), { defaultModelId: 'openrouter-7' });
    const resolved = await models.resolveBaseUrl('u1');
    expect(resolved.provider.id).toBe('openrouter-7');
    expect(resolved.source).toBe('global');
    expect(resolved.baseUrl).toBe('https://openrouter.ai/api/v1');
  });

  it("lets the pack's own engine beat the account default", async () => {
    const models = await build(gatewayEndpoints('u1', 425), { defaultModelId: 'openrouter-7' });
    const resolved = await models.resolveBaseUrl('u1', undefined, 'openrouter-3');
    expect(resolved.provider.id).toBe('openrouter-3');
    expect(resolved.source).toBe('pack');
  });

  it('lets an explicit request beat both', async () => {
    const models = await build(gatewayEndpoints('u1', 425), { defaultModelId: 'openrouter-7' });
    const resolved = await models.resolveBaseUrl('u1', 'openrouter-1', 'openrouter-3');
    expect(resolved.provider.id).toBe('openrouter-1');
    expect(resolved.source).toBe('request');
  });

  it('treats a cleared pack endpoint as naming nothing, not as an id to look up', async () => {
    const models = await build(gatewayEndpoints('u1', 425), { defaultModelId: 'openrouter-7' });
    const resolved = await models.resolveBaseUrl('u1', undefined, null);
    expect(resolved.provider.id).toBe('openrouter-7');
    expect(resolved.source).toBe('global');
  });

  it('honours the account override, so a pinned pack runs on the default too', async () => {
    const models = await build(gatewayEndpoints('u1', 425), {
      defaultModelId: 'openrouter-7', globalModelOverride: true,
    });
    const resolved = await models.resolveBaseUrl('u1', undefined, 'openrouter-3');
    expect(resolved.provider.id).toBe('openrouter-7');
    expect(resolved.source).toBe('global');
  });

  it('puts the pack back on its own engine when the override is off', async () => {
    const models = await build(gatewayEndpoints('u1', 425), {
      defaultModelId: 'openrouter-7', globalModelOverride: false,
    });
    const resolved = await models.resolveBaseUrl('u1', undefined, 'openrouter-3');
    expect(resolved.provider.id).toBe('openrouter-3');
    expect(resolved.source).toBe('pack');
  });

  it('still runs a sole endpoint that nothing names, and says so', async () => {
    const models = await build(gatewayEndpoints('u1', 1));
    const resolved = await models.resolveBaseUrl('u1');
    expect(resolved.provider.id).toBe('openrouter-0');
    expect(resolved.source).toBe('sole');
  });

  it('errors rather than falling back to the default when a named endpoint is gone', async () => {
    const models = await build(gatewayEndpoints('u1', 425), { defaultModelId: 'openrouter-7' });
    await expect(models.resolveBaseUrl('u1', undefined, 'deleted')).rejects.toThrow(/Model deleted not found/);
  });

  it('says plainly what to do when the default is an agent on a machine and the work cannot go there', async () => {
    const said = /Your default is an agent on your machine, and this work cannot be handed to a machine/;
    await expect((await build([], { defaultModelId: 'machine:d1:claude-code' })).resolveBaseUrl('u1')).rejects.toThrow(said);
    await expect((await build(gatewayEndpoints('u1', 3), { defaultModelId: 'machine:d1:claude-code' })).resolveBaseUrl('u1')).rejects.toThrow(said);
    expect((await (await build(gatewayEndpoints('u1', 3), { defaultModelId: 'machine:d1:claude-code' })).resolveBaseUrl('u1', 'openrouter-2')).provider.id).toBe('openrouter-2');
  });

  it('does not reach another tenant\'s endpoint through the default', async () => {
    const models = await build(gatewayEndpoints('u2', 3), { defaultModelId: 'openrouter-1' });
    await expect(models.resolveBaseUrl('u1')).rejects.toThrow(/No models available/);
  });
});

describe('a check space borrowing its person\'s models', () => {
  it('sees and resolves the person\'s models, on the person\'s default, with nothing of its own', async () => {
    const models = await build(gatewayEndpoints('u1', 3), { defaultModelId: 'openrouter-2' });
    const db = (models as unknown as { db: MongoDB }).db;
    await db.accounts.saveUser({ id: 'space-1', email: 'space-1@checks.internal', emailVerified: true, twoFactorEnabled: false, createdAt: 'now', space: { person: 'u1', checkRunId: 'c1', scenarioId: 's1' } });

    expect((await models.list('space-1')).map((provider) => provider.id)).toEqual(['openrouter-0', 'openrouter-1', 'openrouter-2']);
    const resolved = await models.resolveBaseUrl('space-1');
    expect(resolved.provider.id).toBe('openrouter-2');
    expect(resolved.source).toBe('global');
  });
});

describe('an endpoint named by a host', () => {
  it('is refused when the name resolves to this machine or the private network, as an address would be', async () => {
    const dns = (await import('node:dns/promises')).default;
    const lookup = vi.spyOn(dns, 'lookup').mockImplementation((async (host: string) => (host === '127.0.0.1.nip.io' ? [{ address: '127.0.0.1', family: 4 }] : [{ address: '93.184.216.34', family: 4 }])) as never);
    try {
      const sneaky = await build([{ id: 'sneaky', ownerId: 'u1', name: 'Sneaky', baseUrl: 'http://127.0.0.1.nip.io:3001/api', model: 'm', createdAt: 't' }], { defaultModelId: 'sneaky' });
      await expect(sneaky.resolveBaseUrl('u1')).rejects.toThrow('Endpoint "Sneaky" is no longer allowed: 127.0.0.1.nip.io resolves to 127.0.0.1 is a private, loopback, mesh or reserved address');
      const honest = await build([{ id: 'honest', ownerId: 'u1', name: 'Honest', baseUrl: 'https://models.example.com/v1', model: 'm', createdAt: 't' }], { defaultModelId: 'honest' });
      expect((await honest.resolveBaseUrl('u1')).baseUrl).toBe('https://models.example.com/v1');
    } finally {
      lookup.mockRestore();
    }
  });
});

const k3s = inject('k3s');
const namespaces = testNamespaces(k3s);
const QWEN = namespaces.name('qwen');

afterAll(async () => { await namespaces.removeAll(); });

const SERVED = `apiVersion: v1
kind: Pod
metadata: {name: server, namespace: ${QWEN}, labels: {app: qwen}}
spec:
  containers:
  - name: server
    image: busybox:1.37
    command: [sh, -c, "mkdir -p /w/v1 && echo served-by-qwen > /w/v1/models && httpd -f -p 8000 -h /w"]
---
apiVersion: v1
kind: Service
metadata: {name: ${QWEN}-vllm, namespace: ${QWEN}}
spec:
  selector: {app: qwen}
  ports: [{port: 8000, targetPort: 8000}]
`;

describe('a model deployed as an app on the person\'s machine', () => {
  it('is reached at its service on that machine\'s cluster, so a run talks to the model the person deployed', async () => {
    const KEY = 'model-reach-key' as never;
    const db = await testDatabase();
    const cluster = { id: 'machine-gpu', name: 'gpu', provider: 'machine', machineId: 'gpu', status: 'healthy', ownerId: 'u1', createdAt: 't', kubeconfigEnc: encryptValue(k3s.admin, KEY) } as ClusterMetadata;
    await db.infrastructure.saveCluster(cluster);
    await db.accounts.saveUser({ id: 'u1', email: 'u@example.com', emailVerified: true, createdAt: new Date().toISOString() } as UserMetadata);
    const access = new ClusterAccess({ clusters: db.infrastructure, here: { root: false }, folder: mkdtempSync(join(tmpdir(), 'koala-model-reach-')), processes: nodeProcesses, streams: nodeStreams, tools: CLUSTER_TOOL_PATHS, dataKey: KEY });
    await access.kubectl(cluster.id, ['create', 'namespace', QWEN]);
    await access.apply(cluster.id, SERVED);
    await untilRolledOut((args) => access.kubectl(cluster.id, args), QWEN, 'pod/server');
    const deployed = { id: 'vllm-1', name: 'Qwen', appType: 'vllm', status: 'running', clusterId: cluster.id, namespace: QWEN, vllmModel: 'Qwen/Qwen3', vllmToolCallingEnabled: true, vllmToolCallParser: 'hermes', ownerId: 'u1', strategy: 'native', createdAt: 't' } as DeploymentMetadata;
    const proxy = sharedClusterProxy(access);
    const models = new ModelService(db, { getAll: async () => [deployed] }, { getById: async () => cluster } as never, proxy, { read: async () => undefined }, 'master-key');

    const resolved = await models.resolveBaseUrl('u1', 'vllm-1');

    expect(resolved).toMatchObject({ provider: { id: 'vllm-1' }, source: 'request' });
    expect(resolved.baseUrl).toMatch(/\/v1$/);
    expect(await (await fetch(`${resolved.baseUrl}/models`)).text()).toBe('served-by-qwen\n');
    proxy.stopForCluster(cluster.id);
  });
});
