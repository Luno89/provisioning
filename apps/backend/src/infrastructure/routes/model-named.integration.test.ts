import axios from 'axios';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { http, interceptHttp, passthrough } from '@koala/engine-core/testing/http';
import { testDatabase } from '../../platform/lib/test-database.js';
import { mountRouter, type Harness } from '../../platform/routes/test-harness.js';
import { testDataDir } from '../../platform/testing/data-dir.js';
import { huggingFaceServing, LLAMA_3_2_3B_INSTRUCT, QWEN3_8_27B_MXFP4 } from '../testing/hugging-face-models.js';
import { FORMAT_1_MODEL, MINICPM5_2B, radianceModelsServing } from '../testing/rad-files.js';
import { AppService } from '../services/AppService.js';
import { ClusterService } from '../services/ClusterService.js';
import { TemporalBridge } from '../services/TemporalBridge.js';
import { testClusterAccess } from '../testing/cluster-access.js';
import { deploymentsRouter } from './deployments.js';

const KEY = 'model-named-test-key-that-is-at-least-32-characters' as never;
const ANN = { id: 'ann', email: 'ann@model-named.test' };
const CLUSTER = 'machine-ann';
const AMD_CLUSTER = 'machine-amd';
const QUIET = { validateStatus: () => true };
const containing = (text: string): unknown => expect.stringContaining(text);
interceptHttp(
  ...huggingFaceServing(LLAMA_3_2_3B_INSTRUCT, QWEN3_8_27B_MXFP4),
  ...radianceModelsServing([MINICPM5_2B, FORMAT_1_MODEL]),
  http.all(/^http:\/\/localhost:\d+\/api\/deployments/, () => passthrough()),
);

let db: Awaited<ReturnType<typeof testDatabase>>;
let h: Harness;

beforeAll(async () => {
  db = await testDatabase();
  await db.infrastructure.saveCluster({ id: CLUSTER, name: 'desk', machineId: 'ann', status: 'stopped', ownerId: ANN.id, gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 2, runtime: true }] });
  await db.infrastructure.saveCluster({ id: AMD_CLUSTER, name: 'radeon', machineId: 'ann-amd', status: 'stopped', ownerId: ANN.id, gpus: [{ vendor: 'amd', model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 1, runtime: true }] });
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

  it('refuses a Radiance deploy with no model or no .rad file, on an NVIDIA-only machine, or in a .rad format it does not read, and plans a valid AMD request from its .rad header', async () => {
    const blank = { name: 'rad', clusterId: AMD_CLUSTER, appType: 'radiance', strategy: 'native', radianceGpuCount: 1, radianceModel: '' };
    expect(await axios.post(h.url('/api/deployments'), blank, QUIET)).toMatchObject({ status: 400, data: { error: 'name the model Radiance serves: Koala deploys no model it was not told' } });
    expect(await axios.post(h.url('/api/deployments/plan'), blank, QUIET)).toMatchObject({ status: 400, data: { error: 'name the model Radiance serves: Koala deploys no model it was not told' } });

    const noFile = { ...blank, radianceModel: MINICPM5_2B.repo };
    expect(await axios.post(h.url('/api/deployments'), noFile, QUIET)).toMatchObject({ status: 400, data: { error: 'name the .rad file Radiance serves: Koala deploys no model it was not told' } });
    expect(await axios.post(h.url('/api/deployments/plan'), noFile, QUIET)).toMatchObject({ status: 400, data: { error: 'name the .rad file Radiance serves: Koala deploys no model it was not told' } });

    const valid = { ...noFile, radianceFile: 'minicpm5-2b-iq8r.rad' };
    expect(await axios.post(h.url('/api/deployments'), { ...valid, clusterId: CLUSTER }, QUIET)).toMatchObject({ status: 400, data: { error: containing('has no AMD GPU') } });

    const oldFormat = { ...valid, radianceModel: FORMAT_1_MODEL.repo, radianceFile: 'old-format-iq8r.rad' };
    expect(await axios.post(h.url('/api/deployments/plan'), oldFormat, QUIET)).toMatchObject({ status: 200, data: { context: { fits: false, reason: containing('is .rad format 1') } } });
    expect(await axios.post(h.url('/api/deployments'), oldFormat, QUIET)).toMatchObject({ status: 400, data: { error: containing('is .rad format 1') } });

    expect(await axios.post(h.url('/api/deployments/plan'), valid, QUIET)).toMatchObject({ status: 200, data: { context: { fits: true, maxContext: 131072 } } });
    expect(await db.infrastructure.getDeployments()).toEqual([]);
  });

  it('refuses a settings change that would leave a running model server serving no model, and keeps the model it had', async () => {
    await db.infrastructure.saveDeployment({ id: 'd-llm', name: 'llm', namespace: 'llm-abc123', deploymentId: 'llm-abc123', clusterId: CLUSTER, ownerId: ANN.id, strategy: 'native', status: 'running', appType: 'vllm', vllmModel: 'Qwen/Qwen3-8B', vllmGpuCount: 1 });
    await db.infrastructure.saveDeployment({ id: 'd-rad', name: 'rad', namespace: 'rad-abc123', deploymentId: 'rad-abc123', clusterId: AMD_CLUSTER, ownerId: ANN.id, strategy: 'native', status: 'running', appType: 'radiance', radianceModel: LLAMA_3_2_3B_INSTRUCT.repo, radianceGpuCount: 1 });
    expect(await axios.patch(h.url('/api/deployments/d-llm/config'), { vllmModel: '' }, QUIET)).toMatchObject({ status: 400, data: { error: 'name the model vLLM serves: Koala deploys no model it was not told' } });
    expect(await axios.patch(h.url('/api/deployments/d-rad/config'), { radianceModel: '  ' }, QUIET)).toMatchObject({ status: 400, data: { error: 'name the model Radiance serves: Koala deploys no model it was not told' } });
    expect((await db.infrastructure.getDeployments()).find((dep) => dep.id === 'd-llm')).toMatchObject({ vllmModel: 'Qwen/Qwen3-8B' });
    expect((await db.infrastructure.getDeployments()).find((dep) => dep.id === 'd-rad')).toMatchObject({ radianceModel: LLAMA_3_2_3B_INSTRUCT.repo });
  });
});
