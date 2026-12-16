import axios from 'axios';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDatabase } from '../../platform/lib/test-database.js';
import { mountRouter, type Harness } from '../../platform/routes/test-harness.js';
import { testDataDir } from '../../platform/testing/data-dir.js';
import { AppService } from '../services/AppService.js';
import { ClusterService } from '../services/ClusterService.js';
import { TemporalBridge } from '../services/TemporalBridge.js';
import { testClusterAccess } from '../testing/cluster-access.js';
import { deploymentsRouter } from './deployments.js';

const KEY = 'model-named-test-key-that-is-at-least-32-characters' as never;
const ANN = { id: 'ann', email: 'ann@model-named.test' };
const CLUSTER = 'machine-ann';
const QUIET = { validateStatus: () => true };

let db: Awaited<ReturnType<typeof testDatabase>>;
let h: Harness;

beforeAll(async () => {
  db = await testDatabase();
  await db.infrastructure.saveCluster({ id: CLUSTER, name: 'desk', machineId: 'ann', status: 'stopped', ownerId: ANN.id, gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 2, runtime: true }] });
  const clusters = new ClusterService(db, testClusterAccess(db, { dataKey: KEY }));
  const bridge = new TemporalBridge(db, testDataDir(), undefined, KEY, clusters);
  h = await mountRouter({
    prefix: '/api/deployments',
    db,
    router: () => deploymentsRouter({ appService: new AppService(db, {} as never, clusters, {} as never), clusterService: clusters, appExposureService: {} as never, temporalBridge: bridge, toolCalling: { change: async () => undefined } as never, db, io: undefined as never }),
  });
  h.setUser(ANN);
});

afterAll(async () => { await h?.close(); });

describe('a model server is deployed only with the model it serves named', () => {
  it('refuses a vLLM deploy and its plan with no model, saying to name it, and keeps no app', async () => {
    for (const model of [undefined, '', '   ']) {
      const asked = { name: 'llm', clusterId: CLUSTER, appType: 'vllm', strategy: 'native', vllmGpuCount: 1, ...(model === undefined ? {} : { vllmModel: model }) };
      expect(await axios.post(h.url('/api/deployments'), asked, QUIET)).toMatchObject({ status: 400, data: { error: 'name the model vLLM serves: Koala deploys no model it was not told' } });
      expect(await axios.post(h.url('/api/deployments/plan'), asked, QUIET)).toMatchObject({ status: 400, data: { error: 'name the model vLLM serves: Koala deploys no model it was not told' } });
    }
    expect(await db.infrastructure.getDeployments()).toEqual([]);
  });

  it('refuses a TabbyAPI deploy with no model the same way', async () => {
    const asked = { name: 'llm', clusterId: CLUSTER, appType: 'tabbyapi', strategy: 'native', tabbyGpuCount: 1, tabbyModel: '' };
    expect(await axios.post(h.url('/api/deployments'), asked, QUIET)).toMatchObject({ status: 400, data: { error: 'name the model TabbyAPI serves: Koala deploys no model it was not told' } });
    expect(await db.infrastructure.getDeployments()).toEqual([]);
  });

  it('refuses a settings change that would leave a running model server serving no model, and keeps the model it had', async () => {
    await db.infrastructure.saveDeployment({ id: 'd-llm', name: 'llm', namespace: 'llm-abc123', deploymentId: 'llm-abc123', clusterId: CLUSTER, ownerId: ANN.id, strategy: 'native', status: 'running', appType: 'vllm', vllmModel: 'Qwen/Qwen3-8B', vllmGpuCount: 1 });
    expect(await axios.patch(h.url('/api/deployments/d-llm/config'), { vllmModel: '' }, QUIET)).toMatchObject({ status: 400, data: { error: 'name the model vLLM serves: Koala deploys no model it was not told' } });
    expect((await db.infrastructure.getDeployments()).find((dep) => dep.id === 'd-llm')).toMatchObject({ vllmModel: 'Qwen/Qwen3-8B' });
  });
});
