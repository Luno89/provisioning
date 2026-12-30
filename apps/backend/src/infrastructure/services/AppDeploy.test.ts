import { workFor } from '@koala/engine-core/work-for';
import type { WorkflowClient } from '@temporalio/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { encryptValue, type ClusterMetadata, type DeploymentMetadata, type PipelineRunMetadata, type ProjectMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { CapacityError } from '../lib/cluster-capacity.js';
import { deployProjectBuild, planAppDeploy, startAppDeploy, type AppDeployDeps } from './AppDeploy.js';
import { appDeployDepsFor } from '../testing/app-deploy-deps.js';
import { ClusterUnreachable, type ClusterAccess } from './ClusterAccess.js';
import { RADIANCE_IMAGE, TABBYAPI_IMAGE, VLLM_IMAGE } from '../lib/model-images.js';
import type { ToolCallParsers } from '../../models/index.js';
import { http, HttpResponse, interceptHttp } from '@koala/engine-core/testing/http';
import { huggingFaceServing, LLAMA_3_2_3B_INSTRUCT, QWEN3_8_27B_MXFP4, servedAs } from '../testing/hugging-face-models.js';
import { FORMAT_1_MODEL, MINICPM5_2B, QWEN3_8_27B_IQR_V4, QWEN_IMAGE_2_1, radianceModelsServing } from '../testing/rad-files.js';

const TABBY_MODEL = 'turboderp/Qwen3.6-27B-exl3';
const huggingFace = interceptHttp();
beforeEach(() => {
  huggingFace.use(...huggingFaceServing(
    LLAMA_3_2_3B_INSTRUCT,
    QWEN3_8_27B_MXFP4,
    servedAs(QWEN3_8_27B_MXFP4, TABBY_MODEL),
    servedAs(LLAMA_3_2_3B_INSTRUCT, 'Qwen/Qwen2.5-0.5B-Instruct'),
    servedAs(LLAMA_3_2_3B_INSTRUCT, 'someone/their-own-model'),
  ), ...radianceModelsServing([MINICPM5_2B, QWEN3_8_27B_IQR_V4, QWEN_IMAGE_2_1, FORMAT_1_MODEL]));
});

const KEY = 'test-key-that-is-at-least-32-characters-long';
const CLUSTER: ClusterMetadata = { id: 'c1', name: 'shared', machineId: 'shared', status: 'healthy', capacity: { cpuCores: 16, ramGb: 64 }, gpus: [{ vendor: 'nvidia', model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 2, runtime: true }], gpuProblems: [] };
async function deps(cluster: ClusterMetadata = CLUSTER) {
  const db = memoryDatabase();
  await db.infrastructure.saveCluster(cluster);
  const workflow = mock<Pick<WorkflowClient, 'start'>>();
  const access = mock<Pick<ClusterAccess, 'handOver'>>();
  access.handOver.mockImplementation(async (clusterId) => ({ clusterId, reach: { clusterId, kind: 'koala' } }));
  const toolCalling = mock<Pick<ToolCallParsers, 'decide' | 'pick'>>();
  toolCalling.decide.mockResolvedValue({ vllmToolCallingEnabled: true, vllmToolCallParser: 'hermes' });
  toolCalling.pick.mockResolvedValue({
    parser: 'hermes',
    source: 'template',
    sourceLabel: 'from its chat template',
    image: VLLM_IMAGE,
    hfRevision: 'main',
    checkedAt: '2026-12-16T00:00:00.000Z',
    cached: false,
    availableParsers: [{ parser: 'hermes', label: 'Hermes, Qwen 2.5, QwQ, Qwen 3' }],
  });
  const started = () => workflow.start.mock.calls.map(([, options]) => ({ workflowId: options.workflowId, taskQueue: options.taskQueue, args: (options.args as [Record<string, unknown>])[0], memo: options.searchAttributes }));
  const clusterById = async (id: string) => (id === cluster.id ? cluster : undefined);
  const handOver = (clusterId: string) => access.handOver(clusterId);
  const all: AppDeployDeps = appDeployDepsFor({ db, client: () => ({ workflow }) as never, masterKey: KEY, clusterById, handOver, logDir: '/tmp/logs', toolCalling });
  const settle = async (id: string) => { await db.infrastructure.saveDeploymentInfo({ id, status: 'running' }); };
  return { deps: all, db, workflow, started, access, toolCalling, settle };
}

const dep = (over: Partial<DeploymentMetadata>): DeploymentMetadata => ({ id: 'd', name: 'app', clusterId: 'c1', strategy: 'helm', status: 'running', ...over });

describe('two people can each have an app called shop', () => {
  it('gives each owner their own record, id and namespace on the same cluster', async () => {
    const { deps: d, started, db } = await deps();
    const ann = await startAppDeploy(d, { name: 'shop', clusterId: 'c1', appType: 'wordpress' }, 'ann');
    const bob = await startAppDeploy(d, { name: 'shop', clusterId: 'c1', appType: 'wordpress' }, 'bob');
    expect(ann.deployment.id).not.toBe('shop');
    expect(ann.deployment.id).not.toBe(bob.deployment.id);
    expect(ann.deployment.namespace).toMatch(/^shop-[a-f0-9]{6}$/);
    expect(ann.deployment.namespace).not.toBe(bob.deployment.namespace);
    expect((await db.infrastructure.getDeployments()).map((saved) => [saved.ownerId, saved.name, saved.namespace]).sort()).toEqual([
      ['ann', 'shop', ann.deployment.namespace],
      ['bob', 'shop', bob.deployment.namespace],
    ]);
    expect(started().map((run) => run.args.namespace)).toEqual([ann.deployment.namespace, bob.deployment.namespace]);
  });

  it('deploying the same app again as its owner reuses the record, not another owner\'s', async () => {
    const { deps: d, db, settle } = await deps();
    const first = await startAppDeploy(d, { name: 'shop', clusterId: 'c1', appType: 'wordpress' }, 'ann');
    await settle(first.deployment.id);
    await startAppDeploy(d, { name: 'shop', clusterId: 'c1', appType: 'wordpress' }, 'bob');
    const again = await startAppDeploy(d, { name: 'shop', clusterId: 'c1', appType: 'wordpress' }, 'ann');
    expect(again.deployment.id).toBe(first.deployment.id);
    expect(again.deployment.namespace).toBe(first.deployment.namespace);
    expect((await db.infrastructure.getDeployments()).length).toBe(2);
  });
});

describe('a new app under a name the person already gave another', () => {
  const llama = { name: 'Qwen3-8B', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1, vllmModel: 'Qwen/Qwen2.5-0.5B-Instruct' };
  const running = async () => {
    const made = await deps();
    const first = await startAppDeploy(made.deps, llama, 'ann');
    await made.settle(first.deployment.id);
    return { ...made, first };
  };

  it('is refused when it names another model, saying which one has the name, and deploys neither', async () => {
    const { deps: d, db, workflow } = await running();
    await expect(startAppDeploy(d, { ...llama, vllmModel: 'someone/their-own-model' }, 'ann'))
      .rejects.toThrow('Qwen3-8B on shared already runs Qwen/Qwen2.5-0.5B-Instruct, and this asks for someone/their-own-model: give the new app another name. Nothing was deployed.');
    expect(workflow.start).toHaveBeenCalledTimes(1);
    expect((await db.infrastructure.getDeployments()).map((saved) => saved.vllmModel)).toEqual(['Qwen/Qwen2.5-0.5B-Instruct']);
  });

  it('is refused when it is another kind of app', async () => {
    const { deps: d, workflow } = await running();
    await expect(startAppDeploy(d, { name: 'Qwen3-8B', clusterId: 'c1', appType: 'wordpress' }, 'ann'))
      .rejects.toThrow('Qwen3-8B on shared is a vllm app, and this asks for wordpress: give the new app another name. Nothing was deployed.');
    expect(workflow.start).toHaveBeenCalledTimes(1);
  });

  it('is that app deployed again when it names the same model', async () => {
    const { deps: d, first, workflow } = await running();
    expect((await startAppDeploy(d, llama, 'ann')).deployment.id).toBe(first.deployment.id);
    expect(workflow.start).toHaveBeenCalledTimes(2);
  });
});

describe('starting a deploy', () => {
  it('records the app as deploying with its workflow and log, and starts the workflow on the cluster queue as its owner', async () => {
    const { deps: d, db, workflow, started } = await deps();
    const { workflowId, deployment } = await startAppDeploy(d, { name: 'shop', clusterId: 'c1', appType: 'wordpress', storage: { data: '10Gi' } }, 'ann');
    const [record] = await db.infrastructure.getDeployments();
    expect(record).toMatchObject({ id: deployment.id, status: 'deploying', temporalWorkflowId: workflowId, generation: 1, followedFor: { workflowId, action: 'app-deploy' }, ownerId: 'ann', appType: 'wordpress', storage: { data: '10Gi' }, publicAccess: 'private' });
    expect(record).not.toHaveProperty('asked');
    expect(record).not.toHaveProperty('modules');
    expect(record?.lastLogPath).toMatch(/^\/tmp\/logs\/\d+-[a-z0-9]+-C3\.log$/);
    expect(workflowId).toBe(`app-${deployment.id}-1`);
    expect(workflow.start).toHaveBeenCalledTimes(1);
    expect(started()[0]).toMatchObject({ taskQueue: 'cluster-ops-queue', args: { name: 'shop', clusterName: 'shared', appType: 'wordpress', storage: { data: '10Gi' }, deploymentId: deployment.deploymentId } });
    expect(started()[0]?.args).not.toHaveProperty('modules');
  });

  it('hands the workflow the reach worked out for the app\'s cluster, and nothing else about reaching it', async () => {
    const { deps: d, started, access } = await deps();
    await startAppDeploy(d, { name: 'shop', clusterId: 'c1', appType: 'wordpress' }, 'ann');
    expect(access.handOver).toHaveBeenCalledWith('c1');
    expect(started()[0]?.args).toMatchObject({ clusterId: 'c1', reach: { clusterId: 'c1', kind: 'koala' } });
    expect(started()[0]?.args).not.toHaveProperty('machine');
    expect(started()[0]?.args).not.toHaveProperty('kubeconfig');
    expect(started()[0]?.args).not.toHaveProperty('clusterGpuEnabled');
  });

  it('hands a machine over as the machine to start, since its cluster may be stopped until the deploy starts it', async () => {
    const { deps: d, started, access } = await deps();
    access.handOver.mockResolvedValue({ clusterId: 'c1', machine: { deviceId: 'desk' } });
    await startAppDeploy(d, { name: 'shop', clusterId: 'c1', appType: 'wordpress' }, 'ann');
    expect(started()[0]?.args).toMatchObject({ clusterId: 'c1', machine: { deviceId: 'desk' } });
    expect(started()[0]?.args).not.toHaveProperty('reach');
  });

  it('refuses a deploy to a cluster that cannot be reached, saying why, before it records or starts anything', async () => {
    const { deps: d, db, workflow, access } = await deps();
    access.handOver.mockRejectedValue(new ClusterUnreachable('c1', 'other-kind', 'shared is a k3d cluster, and every cluster Koala reaches is a machine\'s'));
    await expect(startAppDeploy(d, { name: 'shop', clusterId: 'c1', appType: 'wordpress' }, 'ann')).rejects.toThrow('every cluster Koala reaches is a machine\'s');
    expect(await db.infrastructure.getDeployments()).toEqual([]);
    expect(workflow.start).not.toHaveBeenCalled();
  });

  it('records a new app under the cluster\'s own id, however the request named it', async () => {
    const { deps: d } = await deps();
    const named = await startAppDeploy({ ...d, clusterById: async (id) => (id === 'by-another-name' || id === CLUSTER.id ? CLUSTER : undefined) }, { name: 'blog', clusterId: 'by-another-name', appType: 'wordpress' });
    expect(named.deployment.clusterId).toBe(CLUSTER.id);
  });

  it('refuses a new app with no name or cluster before it records anything', async () => {
    const { deps: d, db } = await deps();
    await expect(startAppDeploy(d, { clusterId: 'c1' }, 'ann')).rejects.toThrow('a new app needs a name and a cluster to deploy to');
    expect(await db.infrastructure.getDeployments()).toEqual([]);
  });

  it('refuses an app a person starts when the cluster cannot fit it', async () => {
    const small: ClusterMetadata = { ...CLUSTER, capacity: { cpuCores: 2, ramGb: 2 } };
    const { deps: d, db, workflow } = await deps(small);
    await expect(startAppDeploy(d, { name: 'llm', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1 }, 'ann')).rejects.toBeInstanceOf(CapacityError);
    expect(await db.infrastructure.getDeployments()).toEqual([]);
    expect(workflow.start).not.toHaveBeenCalled();
  });

  it('refuses a model server a person starts on a machine that has not said how big it is, saying why, before it records anything', async () => {
    const { capacity: _unreported, ...unsized } = CLUSTER;
    const { deps: d, db, workflow } = await deps(unsized);
    await expect(startAppDeploy(d, { name: 'llm', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1 }, 'ann')).rejects.toThrow('vLLM needs about 5.6 GiB of RAM, and shared has not said how much it has');
    expect(await db.infrastructure.getDeployments()).toEqual([]);
    expect(workflow.start).not.toHaveBeenCalled();
  });

  it('does not check capacity for platform work started without a person', async () => {
    const small: ClusterMetadata = { ...CLUSTER, capacity: { cpuCores: 2, ramGb: 2 } };
    const { deps: d, workflow } = await deps(small);
    await startAppDeploy(d, { name: 'llm', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1 });
    expect(workflow.start).toHaveBeenCalledTimes(1);
  });

  it('finds an existing record by its id and keeps its namespace', async () => {
    const { deps: d, db, started } = await deps();
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'd1', name: 'blog', namespace: 'blog-aaaaaa', ownerId: 'ann', appType: 'wordpress' }));
    const { deployment } = await startAppDeploy(d, { id: 'd1', clusterId: 'c1' }, 'ann');
    expect(deployment.namespace).toBe('blog-aaaaaa');
    expect(started()[0]?.args.namespace).toBe('blog-aaaaaa');
    expect((await db.infrastructure.getDeployments())).toHaveLength(1);
  });

  it('deploys a project\'s image from the repository and tag of its image tag', async () => {
    const { deps: d, started } = await deps();
    await startAppDeploy(d, { name: 'books', clusterId: 'c1', appType: 'gitapp', gitappProjectId: 'p1', gitappImageTag: 'registry.local:5000/acme/books:abc123', gitappEnv: 'A=1' }, 'ann');
    expect(started()[0]?.args).toMatchObject({ odooRepo: 'registry.local:5000/acme/books', odooTag: 'abc123', gitappEnv: 'A=1' });
  });

  it('takes a repository and tag given for the app, but never Odoo\'s placeholder image over another app\'s', async () => {
    const { deps: d, db, started, settle } = await deps();
    await startAppDeploy(d, { name: 'a', clusterId: 'c1', appType: 'wordpress', webRepo: 'bitnami/wordpress', webTag: '6' }, 'ann');
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'b', name: 'b', appType: 'wordpress', ownerId: 'ann', webRepo: 'bitnami/wordpress', webTag: '6' }));
    await startAppDeploy(d, { name: 'b', clusterId: 'c1', appType: 'wordpress', odooRepo: 'library/odoo', odooTag: '17' }, 'ann');
    await settle('b');
    await startAppDeploy(d, { name: 'b', clusterId: 'c1', appType: 'wordpress', webRepo: 'bitnami/wordpress', webTag: '7' }, 'ann');
    expect(started().map((run) => [run.args.odooRepo, run.args.odooTag])).toEqual([['bitnami/wordpress', '6'], ['bitnami/wordpress', '6'], ['bitnami/wordpress', '7']]);
  });

  it('gives every model app the cache folder on its machine and the image it runs, which its download runs in too', async () => {
    const { deps: d, started } = await deps({ ...CLUSTER, cacheOwner: { uid: 1000, gid: 1001 } });
    await startAppDeploy(d, { name: 'llm', clusterId: 'c1', appType: 'tabbyapi', tabbyGpuCount: 1, tabbyCachePvc: 'models' }, 'ann');
    await startAppDeploy(d, { name: 'big', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1, vllmCachePvc: 'weights' }, 'ann');
    await startAppDeploy(d, { name: 'shop', clusterId: 'c1', appType: 'wordpress' }, 'ann');
    expect(started().map((run) => [run.args.modelCacheHostPath, run.args.modelImage, run.args.modelCacheOwner])).toEqual([
      ['/var/lib/rancher/models', TABBYAPI_IMAGE, { uid: 1000, gid: 1001 }],
      ['/var/lib/rancher/weights', VLLM_IMAGE, { uid: 1000, gid: 1001 }],
      [undefined, undefined, undefined],
    ]);
  });

  it('gives a model the Hugging Face token the person stored, or none, and never one from the process\'s environment', async () => {
    const { deps: d, db, started } = await deps();
    await db.accounts.saveUser({ id: 'ann', email: 'a@b.c', twoFactorEnabled: false, emailVerified: true, createdAt: 'x', credentials: { huggingface: { hfToken: encryptValue('hf_mine', KEY) } } } as never);
    await db.accounts.saveUser({ id: 'bob', email: 'b@b.c', twoFactorEnabled: false, emailVerified: true, createdAt: 'x' });
    process.env.HF_TOKEN = 'hf_from_the_environment';
    try {
      await startAppDeploy(d, { name: 'm1', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1 }, 'ann');
      await startAppDeploy(d, { name: 'm2', clusterId: 'c1', appType: 'tabbyapi', tabbyGpuCount: 1 }, 'ann');
      await startAppDeploy(d, { name: 'm3', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1 }, 'bob');
      await startAppDeploy(d, { name: 'm4', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1 });
    } finally {
      delete process.env.HF_TOKEN;
    }
    expect(started().map((run) => [run.args.vllmHfToken, run.args.tabbyHfToken])).toEqual([['hf_mine', undefined], [undefined, 'hf_mine'], [undefined, undefined], [undefined, undefined]]);
  });

  it('keeps the token it was given rather than looking one up', async () => {
    const { deps: d, db, started } = await deps();
    await db.accounts.saveUser({ id: 'ann', email: 'a@b.c', twoFactorEnabled: false, emailVerified: true, createdAt: 'x', credentials: { huggingface: { hfToken: encryptValue('hf_mine', KEY) } } } as never);
    await startAppDeploy(d, { name: 'm1', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1, vllmHfToken: '  hf_given  ' }, 'ann');
    await startAppDeploy(d, { name: 'm2', clusterId: 'c1', appType: 'tabbyapi', tabbyGpuCount: 1, tabbyHfToken: 'hf_given_tabby' }, 'ann');
    expect(started().map((run) => [run.args.vllmHfToken, run.args.tabbyHfToken])).toEqual([['hf_given', undefined], [undefined, 'hf_given_tabby']]);
  });

  it('refuses to deploy a model, saying why, when the saved token can no longer be read', async () => {
    const { deps: d, db, started } = await deps();
    await db.accounts.saveUser({ id: 'ann', email: 'a@b.c', twoFactorEnabled: false, emailVerified: true, createdAt: 'x', credentials: { huggingface: { hfToken: encryptValue('hf_mine', 'a-key-since-rotated-away-from-this-koala') } } } as never);
    await expect(startAppDeploy(d, { name: 'm1', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1 }, 'ann'))
      .rejects.toThrow('your huggingface hfToken was saved under a key this Koala no longer holds; enter it again under Settings › Connections');
    expect(started()).toEqual([]);
  });
});

describe('an Immich deploy', () => {
  const photos = { name: 'photos', clusterId: 'c1', appType: 'immich', strategy: 'native' as const };

  it('runs on the CPU when no GPU was picked, though the machine has free ones, asking for none, and keeps that on the app', async () => {
    const { deps: d, db, started } = await deps();
    const { deployment } = await startAppDeploy(d, photos, 'ann');
    expect(started()[0]?.args).toMatchObject({ immichGpu: 'none' });
    expect(started()[0]?.args).not.toHaveProperty('gpuResource');
    const kept = (await db.infrastructure.getDeployments()).find((one) => one.id === deployment.id);
    expect(kept?.immichGpu).toBe('none');
    expect(kept?.gpuResource).toBeFalsy();
  });

  it('is given the GPU the person picked, under the resource the machine offers it as, and keeps the pick on the app', async () => {
    const { deps: d, db, started } = await deps();
    const { deployment } = await startAppDeploy(d, { ...photos, immichGpu: 'nvidia' }, 'ann');
    expect(started()[0]?.args).toMatchObject({ immichGpu: 'nvidia', gpuResource: 'nvidia.com/gpu' });
    expect((await db.infrastructure.getDeployments()).find((one) => one.id === deployment.id)).toMatchObject({ immichGpu: 'nvidia', gpuResource: 'nvidia.com/gpu' });
  });

  it('is refused with the reason, never put on the CPU instead, when the machine cannot give the GPU picked', async () => {
    const { deps: d, db, workflow } = await deps({ ...CLUSTER, gpus: [] });
    await expect(startAppDeploy(d, { ...photos, immichGpu: 'nvidia' }, 'ann')).rejects.toThrow('This app asks for 1 NVIDIA GPU, and shared shows none: no NVIDIA or AMD GPU answers there, so apps there cannot be given one.');
    expect(workflow.start).not.toHaveBeenCalled();
    expect(await db.infrastructure.getDeployments()).toEqual([]);
  });

  it('deployed again keeps its pick, or takes the one the new request makes, giving its GPU back for the CPU', async () => {
    const { deps: d, db, started, settle } = await deps();
    const { deployment } = await startAppDeploy(d, { ...photos, immichGpu: 'nvidia' }, 'ann');
    await settle(deployment.id);
    await startAppDeploy(d, { ...photos, id: deployment.id }, 'ann');
    expect(started()[1]?.args).toMatchObject({ immichGpu: 'nvidia', gpuResource: 'nvidia.com/gpu' });
    await settle(deployment.id);
    await startAppDeploy(d, { ...photos, id: deployment.id, immichGpu: 'none' }, 'ann');
    expect(started()[2]?.args).toMatchObject({ immichGpu: 'none' });
    expect(started()[2]?.args).not.toHaveProperty('gpuResource');
    expect((await db.infrastructure.getDeployments())[0]?.gpuResource).toBeFalsy();
  });
});

describe('a deploy that asks for GPUs', () => {
  const RTX = { vendor: 'nvidia' as const, model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 2, runtime: true };
  const desk: ClusterMetadata = { ...CLUSTER, gpus: [RTX], gpuProblems: [] };

  it('goes ahead on the machine\'s GPUs, handing the workflow the vendor the machine reports, the resource its cards are offered under and the count asked', async () => {
    const { deps: d, started } = await deps(desk);
    await startAppDeploy(d, { name: 'llm', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 2 }, 'ann');
    expect(started()[0]?.args).toMatchObject({ vllmGpuCount: 2, vllmGpuVendor: 'nvidia', gpuResource: 'nvidia.com/gpu' });
  });

  it('on an AMD machine asks for the card\'s own product resource, never the integrated GPU\'s', async () => {
    const r9700 = { vendor: 'amd' as const, model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 1, runtime: true };
    const { deps: d, started } = await deps({ ...CLUSTER, gpus: [r9700], gpuProblems: [] });
    await startAppDeploy(d, { name: 'llm', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1 }, 'ann');
    expect(started()[0]?.args).toMatchObject({ vllmGpuCount: 1, vllmGpuVendor: 'amd', gpuResource: 'amd.com/gpu-ai-pro-r9700' });
  });

  it('is refused with the fix before anything is recorded or started: more GPUs than the machine has, or none said', async () => {
    const { deps: d, db, workflow } = await deps(desk);
    await expect(startAppDeploy(d, { name: 'llm', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 3 }, 'ann')).rejects.toThrow('This app asks for 3 NVIDIA GPUs, and shared has 2 NVIDIA GPUs. Ask for 2 or fewer.');
    await expect(startAppDeploy(d, { name: 'tabby', clusterId: 'c1', appType: 'tabbyapi' }, 'ann')).rejects.toThrow('Say how many GPUs TabbyAPI uses: 1 or more. Koala runs no model on CPU.');
    expect(workflow.start).not.toHaveBeenCalled();
    expect((await db.infrastructure.getDeployments()).map((entry) => entry.status)).not.toContain('deploying');
  });

  it.each([
    ['vllm', 'vllmGpuCount', RTX],
    ['tabbyapi', 'tabbyGpuCount', RTX],
    ['radiance', 'radianceGpuCount', { ...RTX, vendor: 'amd' as const, model: 'AMD Radeon AI PRO R9700', resource: 'amd.com/gpu-ai-pro-r9700' }],
  ] as const)('gives %s deployed again under its name the GPUs the new request asks for, and keeps them on the app', async (appType, count, card) => {
    const { deps: d, db, started, settle } = await deps({ ...desk, gpus: [card] });
    const llm = { name: 'llm', clusterId: 'c1', appType, [count]: 1 };
    const { deployment } = await startAppDeploy(d, llm, 'ann');
    await settle(deployment.id);
    const again = await startAppDeploy(d, { ...llm, [count]: 2 }, 'ann');
    expect(again.deployment.id).toBe(deployment.id);
    expect(started()[1]?.args).toMatchObject({ [count]: 2, gpuResource: card.resource });
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ [count]: 2 });
  });

  it('keeps the GPUs of an app deployed again by a request that names none', async () => {
    const { deps: d, started, settle } = await deps(desk);
    const { deployment } = await startAppDeploy(d, { name: 'llm', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 2 }, 'ann');
    await settle(deployment.id);
    await startAppDeploy(d, { name: 'llm', clusterId: 'c1', appType: 'vllm' }, 'ann');
    expect(started()[1]?.args).toMatchObject({ vllmGpuCount: 2, vllmGpuVendor: 'nvidia' });
  });

  it('moves vLLM deployed again to the vendor the new request names', async () => {
    const both = { ...desk, gpus: [RTX, { ...RTX, vendor: 'amd' as const, model: 'AMD Radeon AI PRO R9700', resource: 'amd.com/gpu-ai-pro-r9700' }] };
    const { deps: d, started, settle } = await deps(both);
    const llm = { name: 'llm', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1 };
    const { deployment } = await startAppDeploy(d, { ...llm, vllmGpuVendor: 'nvidia' }, 'ann');
    await settle(deployment.id);
    await startAppDeploy(d, { ...llm, vllmGpuVendor: 'amd' }, 'ann');
    expect(started()[1]?.args).toMatchObject({ vllmGpuVendor: 'amd', gpuResource: 'amd.com/gpu-ai-pro-r9700' });
  });

  it('refuses an app deployed again with more GPUs than its machine has, leaving it as it was', async () => {
    const { deps: d, db, workflow, settle } = await deps(desk);
    const llm = { name: 'llm', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1 };
    const { deployment } = await startAppDeploy(d, llm, 'ann');
    await settle(deployment.id);
    await expect(startAppDeploy(d, { ...llm, vllmGpuCount: 3 }, 'ann')).rejects.toThrow('This app asks for 3 NVIDIA GPUs, and shared has 2 NVIDIA GPUs. Ask for 2 or fewer.');
    expect(workflow.start).toHaveBeenCalledTimes(1);
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ vllmGpuCount: 1, status: 'running' });
  });

  it('refuses a new app that does not say which app it is', async () => {
    const { deps: d, db } = await deps();
    await expect(startAppDeploy(d, { name: 'shop', clusterId: 'c1' }, 'ann')).rejects.toThrow('a new app needs its type: say which app to deploy');
    expect(await db.infrastructure.getDeployments()).toEqual([]);
  });
});

describe('MinIO is no longer an app to deploy', () => {
  const refusal = 'MinIO is no longer an app Koala deploys: a MinIO app you already run can still be removed, and Koala keeps your files in its own store';

  it('refuses a new MinIO app, saying why, and records nothing', async () => {
    const { deps: d, db, workflow } = await deps();
    await expect(startAppDeploy(d, { name: 'files', clusterId: 'c1', appType: 'minio' }, 'ann')).rejects.toThrow(refusal);
    expect(workflow.start).not.toHaveBeenCalled();
    expect(await db.infrastructure.getDeployments()).toEqual([]);
  });

  it('refuses to deploy a MinIO app someone already runs again, leaving its record as it was', async () => {
    const { deps: d, db, workflow } = await deps();
    const running = dep({ id: 'd1', name: 'files', ownerId: 'ann', appType: 'minio', minioRootUser: 'koala', minioRootPassword: 'kept' });
    await db.infrastructure.saveDeploymentInfo(running);
    await expect(startAppDeploy(d, { id: 'd1', clusterId: 'c1' }, 'ann')).rejects.toThrow(refusal);
    expect(workflow.start).not.toHaveBeenCalled();
    expect(await db.infrastructure.getDeployments()).toEqual([expect.objectContaining({ id: 'd1', status: 'running', appType: 'minio' })]);
  });
});

describe('a model app\'s context, planned for the GPUs it is given', () => {
  const r9700 = { vendor: 'amd' as const, model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 1, runtime: true };
  const owners = { ...CLUSTER, gpus: [r9700], gpuProblems: [] };
  const qwen = { name: 'qwen', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1, vllmModel: QWEN3_8_27B_MXFP4.repo };

  it('gives vLLM the largest context that fits beside the weights, not the model\'s own 262144 that ran out of GPU memory', async () => {
    const { deps: d, started, db } = await deps(owners);
    await startAppDeploy(d, qwen, 'ann');
    expect(started()[0]?.args).toMatchObject({ vllmMaxModelLen: 101376 });
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ vllmMaxModelLen: 101376 });
  });

  it('gives TabbyAPI the largest context its cache holds, up to the model\'s own maximum', async () => {
    const { deps: d, started } = await deps({ ...CLUSTER, gpus: [{ vendor: 'nvidia', model: 'NVIDIA GeForce RTX 5090', memoryMiB: 32607, resource: 'nvidia.com/gpu', count: 1, runtime: true }], gpuProblems: [] });
    await startAppDeploy(d, { name: 'tabby', clusterId: 'c1', appType: 'tabbyapi', tabbyGpuCount: 1, tabbyModel: QWEN3_8_27B_MXFP4.repo, tabbyCacheMode: 'FP16' }, 'ann');
    expect(started()[0]?.args).toMatchObject({ tabbyMaxSeqLen: 190 * 1024, tabbyCacheMode: 'FP16' });
  });

  it('keeps a context the person typed that fits', async () => {
    const { deps: d, started } = await deps(owners);
    await startAppDeploy(d, { ...qwen, vllmMaxModelLen: 32768 }, 'ann');
    expect(started()[0]?.args).toMatchObject({ vllmMaxModelLen: 32768 });
  });

  it('plans the context again when the app is deployed again on other GPUs, or takes the one the new request types', async () => {
    const { deps: d, started, settle } = await deps({ ...owners, gpus: [{ ...r9700, count: 2 }] });
    const { deployment } = await startAppDeploy(d, { ...qwen, vllmGpuCount: 2 }, 'ann');
    expect(started()[0]?.args.vllmMaxModelLen).toBeGreaterThan(101376);
    await settle(deployment.id);
    await startAppDeploy(d, qwen, 'ann');
    expect(started()[1]?.args).toMatchObject({ vllmGpuCount: 1, vllmMaxModelLen: 101376 });
    await settle(deployment.id);
    await startAppDeploy(d, { ...qwen, vllmGpuCount: 2, vllmMaxModelLen: 32768 }, 'ann');
    expect(started()[2]?.args).toMatchObject({ vllmGpuCount: 2, vllmMaxModelLen: 32768 });
  });

  it('keeps the context of an app deployed again on the GPUs it has', async () => {
    const { deps: d, started, settle } = await deps(owners);
    const { deployment } = await startAppDeploy(d, { ...qwen, vllmMaxModelLen: 32768 }, 'ann');
    await settle(deployment.id);
    await startAppDeploy(d, qwen, 'ann');
    expect(started()[1]?.args).toMatchObject({ vllmGpuCount: 1, vllmMaxModelLen: 32768 });
  });

  it('refuses a context the person typed above what fits, with why, before anything is recorded or started', async () => {
    const { deps: d, db, workflow } = await deps(owners);
    await expect(startAppDeploy(d, { ...qwen, vllmMaxModelLen: 262144 }, 'ann')).rejects.toThrow(new CapacityError('You asked for 262144 tokens of context, and at most 101376 fit. 99k tokens of context fit: on 1 × AMD Radeon AI PRO R9700 with 31.9 GiB, vLLM may use 28.7 GiB (90%), and 18.4 GiB of weights and the 4.0 GiB vLLM keeps for itself leave 6.2 GiB for its 16-bit cache, 64 KiB a token.'));
    expect(workflow.start).not.toHaveBeenCalled();
    expect(await db.infrastructure.getDeployments()).toEqual([]);
  });

  it('refuses a model whose weights do not fit the GPUs before anything is deployed', async () => {
    const { deps: d, db, workflow } = await deps({ ...CLUSTER, gpus: [{ vendor: 'nvidia', model: 'NVIDIA GeForce RTX 4080', memoryMiB: 16384, resource: 'nvidia.com/gpu', count: 1, runtime: true }], gpuProblems: [] });
    await expect(startAppDeploy(d, { ...qwen, vllmGpuVendor: 'nvidia' }, 'ann')).rejects.toThrow(/^The model does not fit: on 1 × NVIDIA GeForce RTX 4080 with 16\.0 GiB, vLLM may use 14\.4 GiB \(90%\)/);
    expect(workflow.start).not.toHaveBeenCalled();
    expect(await db.infrastructure.getDeployments()).toEqual([]);
  });

  it('says Hugging Face could not be read, and deploys nothing on a guess', async () => {
    const { deps: d, workflow } = await deps(owners);
    huggingFace.use(http.get(`https://huggingface.co/${QWEN3_8_27B_MXFP4.repo}/raw/:revision/config.json`, () => new HttpResponse(null, { status: 401 })));
    await expect(startAppDeploy(d, qwen, 'ann')).rejects.toThrow(/^Koala could not read amd\/Qwen3\.8-27B-Quark-AWQ-MXFP4 from Hugging Face to plan its context: /);
    expect(workflow.start).not.toHaveBeenCalled();
  });

  it('says what the model\'s config is missing rather than planning from a guess', async () => {
    const { deps: d, workflow } = await deps(owners);
    huggingFace.use(http.get(`https://huggingface.co/${QWEN3_8_27B_MXFP4.repo}/raw/:revision/config.json`, () => HttpResponse.json({ num_hidden_layers: 4, num_attention_heads: 4, head_dim: 64 })));
    await expect(startAppDeploy(d, qwen, 'ann')).rejects.toThrow(new CapacityError('Koala cannot plan amd/Qwen3.8-27B-Quark-AWQ-MXFP4\'s context: its config.json says no max_position_embeddings.'));
    expect(workflow.start).not.toHaveBeenCalled();
  });
});

describe('a Radiance deploy', () => {
  const r9700 = { vendor: 'amd' as const, model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 1, runtime: true };
  const amdDesk = { ...CLUSTER, gpus: [r9700], gpuProblems: [] };
  const minicpm = { name: 'minicpm', clusterId: 'c1', appType: 'radiance', radianceGpuCount: 1, radianceModel: MINICPM5_2B.repo, radianceFile: 'minicpm5-2b-iq8r.rad' };
  const qwenImage = { name: 'pictures', clusterId: 'c1', appType: 'radiance', radianceGpuCount: 1, radianceModel: QWEN_IMAGE_2_1.repo, radianceFile: 'qwen-image-2.1-fp8.rad' };

  it('runs the .rad file picked on the machine\'s AMD card with the largest context its 16-bit cache holds, its pinned image and a key of its own', async () => {
    const { deps: d, started, db } = await deps(amdDesk);
    await startAppDeploy(d, minicpm, 'ann');
    const args = started()[0]?.args;
    expect(args).toMatchObject({ appType: 'radiance', radianceModel: MINICPM5_2B.repo, radianceFile: 'minicpm5-2b-iq8r.rad', radianceGpuCount: 1, gpuResource: 'amd.com/gpu-ai-pro-r9700', radianceKvCacheDtype: 'bf16', radianceMaxModelLen: 131072, modelImage: RADIANCE_IMAGE, modelCacheHostPath: '/var/lib/rancher/radiance-model-cache' });
    expect(args?.radianceApiKey).toMatch(/^[0-9a-f]{48}$/);
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ radianceApiKey: args?.radianceApiKey, radiancePipeline: 'text-generation' });
  });

  it('plans a hybrid model\'s context from the layers its .rad header says keep a cache, and the size of the file picked alone', async () => {
    const { deps: d, started, db } = await deps(amdDesk);
    await startAppDeploy(d, { ...minicpm, radianceModel: QWEN3_8_27B_IQR_V4.repo, radianceFile: 'qwen3.8-27b-iq4r-v4.rad' }, 'ann');
    expect(started()[0]?.args).toMatchObject({ radianceFile: 'qwen3.8-27b-iq4r-v4.rad', radianceMaxModelLen: 226304 });
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ radiancePipeline: 'image-text-to-text' });
  });

  it('runs a model that does not chat once its file fits the GPUs, planning no context for it', async () => {
    const { deps: d, started, db } = await deps(amdDesk);
    await startAppDeploy(d, qwenImage, 'ann');
    const args = started()[0]?.args;
    expect(args).toMatchObject({ radianceModel: QWEN_IMAGE_2_1.repo, radianceFile: 'qwen-image-2.1-fp8.rad' });
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ radiancePipeline: 'text-to-image' });
    expect(args).not.toHaveProperty('radianceMaxModelLen');
  });

  it('refuses a context asked of a model that does not chat, and one whose file does not fit, before anything is recorded or started', async () => {
    const { deps: d, workflow, db } = await deps(amdDesk);
    await expect(startAppDeploy(d, { ...qwenImage, radianceMaxModelLen: 4096 }, 'ann')).rejects.toThrow(new CapacityError('StillDeadcode/radiance-qwen-image-2.1-fp8 does text-to-image, not chat, so it takes no context length: leave it blank.'));
    const small = await deps({ ...CLUSTER, gpus: [{ ...r9700, model: 'AMD Radeon RX 9070 XT', memoryMiB: 16304 }], gpuProblems: [] });
    await expect(startAppDeploy(small.deps, qwenImage, 'ann')).rejects.toThrow(new CapacityError('The model does not fit: on 1 × AMD Radeon RX 9070 XT with 15.9 GiB, 20.0 GiB of weights and the 2.0 GiB Radiance keeps for itself (Koala\'s estimate; Radiance has not been measured) need 22.0 GiB. Pick a smaller quantisation of the model, or more GPUs.'));
    expect(workflow.start).not.toHaveBeenCalled();
    expect(await db.infrastructure.getDeployments()).toEqual([]);
  });

  it('is refused on a machine with only NVIDIA GPUs, naming what runs on them, before anything is recorded or started', async () => {
    const { deps: d, db, workflow } = await deps();
    await expect(startAppDeploy(d, minicpm, 'ann')).rejects.toThrow('This app asks for 1 AMD GPU, and shared has no AMD GPU (it has 2 × NVIDIA GeForce RTX 3090). vLLM runs on its NVIDIA GPUs: deploy it instead; TabbyAPI runs on its NVIDIA GPUs: deploy it instead, or pick another machine that has an AMD GPU.');
    expect(workflow.start).not.toHaveBeenCalled();
    expect(await db.infrastructure.getDeployments()).toEqual([]);
  });

  it('is refused before any download for a .rad file in a format the pinned Radiance does not read, saying which', async () => {
    const { deps: d, workflow } = await deps(amdDesk);
    await expect(startAppDeploy(d, { ...minicpm, radianceModel: FORMAT_1_MODEL.repo, radianceFile: 'old-format-iq8r.rad' }, 'ann')).rejects.toThrow(new CapacityError('old-format-iq8r.rad is .rad format 1, and Radiance 2.10.1 reads only format 2: pick a file converted for it'));
    expect(workflow.start).not.toHaveBeenCalled();
  });

  it('says what the .rad file is missing when it names a repository file that is not there', async () => {
    const { deps: d, workflow } = await deps(amdDesk);
    await expect(startAppDeploy(d, { ...minicpm, radianceFile: 'minicpm5-2b-fp8.rad' }, 'ann')).rejects.toThrow(new CapacityError('Koala could not read StillDeadcode/minicpm5-2b-iq8r from Hugging Face to plan its context: StillDeadcode/minicpm5-2b-iq8r has no file minicpm5-2b-fp8.rad'));
    expect(workflow.start).not.toHaveBeenCalled();
  });
});

describe('the plan the deploy wizard shows before anything is deployed', () => {
  const r9700 = { vendor: 'amd' as const, model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 1, runtime: true };
  const owners = { ...CLUSTER, gpus: [r9700], gpuProblems: [] };

  it('gives the largest context that fits and why, recording and starting nothing', async () => {
    const { deps: d, db, workflow } = await deps(owners);
    expect(await planAppDeploy(d, { clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1, vllmModel: QWEN3_8_27B_MXFP4.repo }, 'ann')).toMatchObject({
      context: { fits: true, maxContext: 101376, reason: '99k tokens of context fit: on 1 × AMD Radeon AI PRO R9700 with 31.9 GiB, vLLM may use 28.7 GiB (90%), and 18.4 GiB of weights and the 4.0 GiB vLLM keeps for itself leave 6.2 GiB for its 16-bit cache, 64 KiB a token.' },
      toolParser: { parser: 'hermes', source: 'template', sourceLabel: 'from its chat template' },
    });
    expect(workflow.start).not.toHaveBeenCalled();
    expect(await db.infrastructure.getDeployments()).toEqual([]);
  });

  it('plans TabbyAPI with the cache it would deploy with when none is picked', async () => {
    const { deps: d } = await deps();
    const plan = await planAppDeploy(d, { clusterId: 'c1', appType: 'tabbyapi', tabbyGpuCount: 1, tabbyModel: TABBY_MODEL }, 'ann');
    expect(plan.context).toMatchObject({ fits: true, reason: expect.stringContaining('for its 8-bit cache') as unknown });
  });

  it('reads the model with the token the person saved, as the deploy would', async () => {
    const { deps: d, db } = await deps(owners);
    await db.accounts.saveUser({ id: 'ann', email: 'a@b.c', twoFactorEnabled: false, emailVerified: true, createdAt: 'x', credentials: { huggingface: { hfToken: encryptValue('hf_mine', KEY) } } } as never);
    const tokens: (string | null)[] = [];
    huggingFace.events.on('request:start', ({ request }) => { tokens.push(request.headers.get('authorization')); });
    await planAppDeploy(d, { clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1, vllmModel: QWEN3_8_27B_MXFP4.repo }, 'ann');
    huggingFace.events.removeAllListeners();
    expect(tokens).toEqual(['Bearer hf_mine', 'Bearer hf_mine']);
  });

  it('says why the GPUs asked for cannot be given, as the deploy would refuse', async () => {
    const { deps: d } = await deps(owners);
    expect(await planAppDeploy(d, { clusterId: 'c1', appType: 'vllm', vllmGpuCount: 2, vllmModel: QWEN3_8_27B_MXFP4.repo }, 'ann'))
      .toEqual({ context: { fits: false, reason: 'This app asks for 2 AMD GPUs, and shared has 1 AMD GPU. Ask for 1 or fewer.' } });
  });

  it('says a Radiance model that does not chat fits its GPUs, with no context to plan', async () => {
    const { deps: d } = await deps(owners);
    expect(await planAppDeploy(d, { clusterId: 'c1', appType: 'radiance', radianceGpuCount: 1, radianceModel: QWEN_IMAGE_2_1.repo, radianceFile: 'qwen-image-2.1-fp8.rad' }, 'ann')).toEqual({
      context: { fits: true, noContext: true, reason: 'The model fits: on 1 × AMD Radeon AI PRO R9700 with 31.9 GiB, 20.0 GiB of weights and the 2.0 GiB Radiance keeps for itself (Koala\'s estimate; Radiance has not been measured) leave 9.9 GiB. It does text-to-image, not chat, so it has no context to plan.' },
    });
  });

  it('has nothing to plan for an app that serves no model', async () => {
    const { deps: d } = await deps();
    expect(await planAppDeploy(d, { clusterId: 'c1', appType: 'wordpress' }, 'ann')).toEqual({});
  });

  it('includes the resolved tool parser from the same ToolCallParsers service when planning a model server', async () => {
    const { deps: d, toolCalling } = await deps(owners);
    const planned = await planAppDeploy(d, { clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1, vllmModel: QWEN3_8_27B_MXFP4.repo }, 'ann');
    expect(toolCalling.pick).toHaveBeenCalledWith(QWEN3_8_27B_MXFP4.repo, expect.objectContaining({ ownerId: 'ann', appType: 'vllm', vendor: 'amd' }));
    expect(planned.toolParser).toMatchObject({ parser: 'hermes', source: 'template', sourceLabel: 'from its chat template' });
  });
});

describe('a vLLM deploy\'s tool calling', () => {
  it('is decided for a new app as the person deploying it, with the token the deploy will use, and recorded and handed on as decided', async () => {
    const { deps: d, started, db, toolCalling } = await deps();
    await startAppDeploy(d, { name: 'llm', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1, vllmModel: 'Qwen/Qwen2.5-0.5B-Instruct', vllmHfToken: 'hf_given' }, 'ann');
    expect(toolCalling.decide).toHaveBeenCalledWith(expect.objectContaining({ vllmModel: 'Qwen/Qwen2.5-0.5B-Instruct', vllmHfToken: 'hf_given' }), { newApp: true, ownerId: 'ann' });
    expect(started()[0]?.args).toMatchObject({ vllmToolCallingEnabled: true, vllmToolCallParser: 'hermes' });
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ vllmToolCallingEnabled: true, vllmToolCallParser: 'hermes' });
  });

  it('stays off when it is decided off', async () => {
    const { deps: d, started, toolCalling } = await deps();
    toolCalling.decide.mockResolvedValue({ vllmToolCallingEnabled: false });
    await startAppDeploy(d, { name: 'llm', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1, vllmModel: 'Qwen/Qwen2.5-0.5B-Instruct', vllmToolCallingEnabled: false }, 'ann');
    expect(started()[0]?.args).toMatchObject({ vllmToolCallingEnabled: false });
  });

  it('is refused with the reason it was refused for, before anything is recorded or started', async () => {
    const { deps: d, db, workflow, toolCalling } = await deps();
    toolCalling.decide.mockResolvedValue({ problem: 'someone/their-own-model\'s chat template has no tool call format Koala knows: pick a parser, or turn tool calling off' });
    await expect(startAppDeploy(d, { name: 'llm', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1, vllmModel: 'someone/their-own-model' }, 'ann'))
      .rejects.toThrow('someone/their-own-model\'s chat template has no tool call format Koala knows: pick a parser, or turn tool calling off');
    expect(workflow.start).not.toHaveBeenCalled();
    expect(await db.infrastructure.getDeployments()).toEqual([]);
  });

  it('is not asked about for an app that is not vLLM', async () => {
    const { deps: d, toolCalling } = await deps();
    await startAppDeploy(d, { name: 'shop', clusterId: 'c1', appType: 'wordpress' }, 'ann');
    expect(toolCalling.decide).not.toHaveBeenCalled();
  });
});

describe('deployProjectBuild', () => {
  it('does not deploy a build again that its app already runs, as a promotion retried after its deploy ended would', async () => {
    const promoted = { id: 'p1', name: 'books', ownerId: 'ann', targetClusterId: 'c1' } as unknown as ProjectMetadata;
    const built = { id: 'run-1', projectId: 'p1', commitSha: 'abc', imageTag: 'registry.local:5000/acme/books:abc123', status: 'succeeded', startedAt: 'x' } as unknown as PipelineRunMetadata;
    const { deps: d, db, workflow, settle } = await deps();
    await db.releases.savePipelineRunInfo(built);
    const first = await deployProjectBuild(d, promoted, built);
    await settle(first.deployment.id);
    const again = await deployProjectBuild(d, promoted, built);
    expect(again.workflowId).toBe(first.workflowId);
    expect(workflow.start).toHaveBeenCalledTimes(1);
  });

  it('joins the deploy of the same build already under way, as a retried promotion does, starting nothing more', async () => {
    const promoted = { id: 'p1', name: 'books', ownerId: 'ann', targetClusterId: 'c1' } as unknown as ProjectMetadata;
    const built = { id: 'run-1', projectId: 'p1', commitSha: 'abc', imageTag: 'registry.local:5000/acme/books:abc123', status: 'succeeded', startedAt: 'x' } as unknown as PipelineRunMetadata;
    const { deps: d, db, workflow } = await deps();
    await db.releases.savePipelineRunInfo(built);
    const first = await deployProjectBuild(d, promoted, built);
    const again = await deployProjectBuild(d, promoted, built);
    expect(again.workflowId).toBe(first.workflowId);
    expect(workflow.start).toHaveBeenCalledTimes(1);
  });

  const project = { id: 'p1', name: 'books', ownerId: 'ann', targetClusterId: 'c1', deployEnv: 'MODE=prod' } as unknown as ProjectMetadata;
  const run = { id: 'run-1', projectId: 'p1', commitSha: 'abc', imageTag: 'registry.local:5000/acme/books:abc123', status: 'succeeded', startedAt: 'x' } as unknown as PipelineRunMetadata;

  it('deploys a built image as the project\'s app and records which deployment promoted it', async () => {
    const { deps: d, db, started } = await deps();
    await db.releases.savePipelineRunInfo(run);
    const { deployment } = await deployProjectBuild(d, project, run);
    expect(deployment).toMatchObject({ name: 'books', appType: 'gitapp', strategy: 'native', gitappProjectId: 'p1', gitappImageTag: run.imageTag, ownerId: 'ann' });
    expect(started()[0]?.args).toMatchObject({ gitappEnv: 'MODE=prod', odooRepo: 'registry.local:5000/acme/books', odooTag: 'abc123' });
    const [promoted] = await db.releases.getPipelineRuns();
    expect(promoted).toMatchObject({ id: 'run-1', deploymentId: deployment.id });
    expect(promoted?.promotedAt).toBeTruthy();
  });

  it('deploys a project\'s app as work for that project, so deleting the project refuses and stops what the deploy still does', async () => {
    const { deps: d, db, workflow } = await deps();
    await db.releases.savePipelineRunInfo(run);
    let during: unknown;
    workflow.start.mockImplementation((async () => { during = workFor(); return undefined; }) as never);
    await deployProjectBuild(d, project, run);
    expect(during).toEqual({ project: 'p1' });
  });

  it('refuses a run with no image and a project with no cluster', async () => {
    const { deps: d } = await deps();
    await expect(deployProjectBuild(d, project, { ...run, imageTag: undefined } as unknown as PipelineRunMetadata)).rejects.toThrow('Pipeline run has no built image to promote');
    await expect(deployProjectBuild(d, { ...project, targetClusterId: undefined } as unknown as ProjectMetadata, run)).rejects.toThrow('Project has no target cluster configured');
  });
});
