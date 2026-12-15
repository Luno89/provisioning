import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WorkflowFailedError } from '@temporalio/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ClusterSteps } from '../activities/cluster-steps.js';
import { ClusterAccess, MODEL_DOWNLOADS, modelJobName, startedMachine, type Reach } from '../infrastructure/index.js';
import { untilListed } from '../infrastructure/testing/rolled-out.js';
import { computeModelFolderName } from '../models/index.js';
import { startHuggingFaceStandIn, STAND_IN_IMAGE, type HuggingFaceStandIn } from '../infrastructure/testing/hugging-face-stand-in.js';
import { privateCluster } from '../infrastructure/testing/private-cluster.js';
import { KUBE_TOOLS } from '@koala/provision';
import { nodeProcesses, nodeStreams } from '../platform/index.js';
import { clusterActivities, type ClusterSetup } from '../worker-cluster.js';
import { readyGpus } from '../activities/machine-gpus.js';
import type { ProvisionTarget } from '@koala/engine-core/koala-install';
import type { Provisioned, ProvisioningRecord } from '../infrastructure/index.js';
import { bundled, temporalTestEnvironment, type TestTemporal } from './testing/temporal-test-env.js';
import type { readiesModel } from './testing/model-ready.fixture-workflow.js';
import { testWorker } from './testing/test-worker.js';
import { NO_SETUP } from './testing/no-cluster-setup.js';


const k3s = await privateCluster(import.meta.filename);
const access = new ClusterAccess({ here: { koalaMachineId: 'dev1', root: false }, folder: mkdtempSync(join(tmpdir(), 'koala-model-ready-')), processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS, serviceAccount: k3s.account });
const DESK: Reach = startedMachine('machine-desk', k3s.admin);

let env: TestTemporal;
let standIn: HuggingFaceStandIn;

beforeAll(async () => {
  env = await temporalTestEnvironment();
  standIn = await startHuggingFaceStandIn(access, DESK, k3s.ending);
});

afterAll(async () => {
  await standIn?.stop();
  await env.teardown();
  await k3s.stop();
});

const worker = async (taskQueue: string, endpoint = standIn.endpoint, setup: ClusterSetup = NO_SETUP) => testWorker(env, {
  namespace: env.namespace ?? 'default',
  taskQueue,
  workflowBundle: await bundled(resolve(import.meta.dirname, 'testing/model-ready.fixture-workflow.ts')),
  activities: clusterActivities({ access } as unknown as ClusterSteps, setup, endpoint),
});

describe('a model app\'s workflows with the cluster worker\'s own activities, on a real cluster', () => {
  it('ready a model by downloading it on the machine that runs it', async () => {
    const taskQueue = `model-ready-${Math.random().toString(36).slice(2, 8)}`;
    const ready = await (await worker(taskQueue)).runUntil(env.client.workflow.execute<typeof readiesModel>('readiesModel', {
      taskQueue, workflowId: `readies-${taskQueue}`,
      args: [{ appType: 'vllm', clusterId: DESK.clusterId, reach: DESK, vllmModel: 'acme/tiny', modelImage: STAND_IN_IMAGE, modelCacheHostPath: `/var/lib/rancher/koala-test-ready-${taskQueue}` }],
    }));
    expect(ready).toBe(true);
  });

  it('ready a model once Hugging Face takes connections, asking again after it refused them', async () => {
    const taskQueue = `model-late-${Math.random().toString(36).slice(2, 8)}`;
    const late = `late-${taskQueue.slice(-6)}`;
    await access.apply(DESK, JSON.stringify({ apiVersion: 'v1', kind: 'Service', metadata: { name: late, namespace: standIn.namespace }, spec: { selector: { app: 'nothing-yet' }, ports: [{ port: 8080 }] } }));
    const address = (await access.kubectl(DESK, ['get', 'service', late, '-n', standIn.namespace, '-o', 'jsonpath={.spec.clusterIP}'])).trim();
    const job = modelJobName(computeModelFolderName('acme/tiny', 'main'));
    const running = await worker(taskQueue, `http://${address}:8080`);
    const ready = running.runUntil(env.client.workflow.execute<typeof readiesModel>('readiesModel', {
      taskQueue, workflowId: `readies-${taskQueue}`,
      args: [{ appType: 'tabbyapi', clusterId: DESK.clusterId, reach: DESK, tabbyModel: 'acme/tiny', tabbyRevision: 'main', modelImage: STAND_IN_IMAGE, modelCacheHostPath: `/var/lib/rancher/koala-test-late-${taskQueue}` }],
    }));
    const refused = await untilListed(access.chartCluster(DESK), `${job} to fail on its refused connection`, [{ kind: 'Job', path: `/apis/batch/v1/namespaces/${MODEL_DOWNLOADS}/jobs` }], (listed) => {
      const own = listed.items.find((item) => item.metadata?.name === job) as { status?: { failed?: number; succeeded?: number } } | undefined;
      if (own?.status?.succeeded) return { hopeless: `${job} succeeded though nothing took its connection` };
      return own?.status?.failed ? { done: true } : { waiting: `${job} has not failed yet` };
    }, k3s.ending).then(() => access.kubectl(DESK, ['logs', `job/${job}`, '-n', MODEL_DOWNLOADS]));
    expect(refused).toMatch(/koala-reach-failed .*"code": "ECONNREFUSED"/);
    await access.kubectl(DESK, ['patch', 'service', late, '-n', standIn.namespace, '-p', JSON.stringify({ spec: { selector: { app: 'hf' } } })]);
    expect(await ready).toBe(true);
  });

  it('stop a vLLM deploy at the GPU check on Koala\'s own machine without NVIDIA\'s CDI support, having Koala set the machine up, saying what to do', async () => {
    const taskQueue = `model-gpu-${Math.random().toString(36).slice(2, 8)}`;
    const own = access.own();
    const asked: ProvisionTarget[] = [];
    const card = { vendor: 'nvidia' as const, model: 'NVIDIA GeForce RTX 4090', memoryMiB: 24564, resource: 'nvidia.com/gpu', count: 1, runtime: true };
    let readied: Promise<Provisioned> = Promise.resolve({ state: 'failed', why: 'the machine was never set up' });
    const settingDeskUp: ClusterSetup = {
      ...NO_SETUP,
      provisioner: {
        ensure: async (target) => {
          asked.push(target);
          readied = readyGpus({ access, reach: own, machine: 'desk', note: () => undefined }, [card]).then((): Provisioned => ({ state: 'up' }), (err: unknown): Provisioned => ({ state: 'failed', why: (err as Error).message }));
          return { id: `provision-${own.clusterId}~2` } as ProvisioningRecord;
        },
        settled: async () => readied,
      },
    };
    const failed = await (await worker(taskQueue, standIn.endpoint, settingDeskUp)).runUntil(env.client.workflow.execute('executeDeployAppWorkflow', {
      taskQueue, workflowId: `deploys-${taskQueue}`,
      args: [{ name: 'llm', clusterId: own.clusterId, reach: own, clusterName: 'desk', appType: 'vllm', vllmGpuCount: 1, vllmGpuVendor: 'nvidia', gpuResource: 'nvidia.com/gpu', strategy: 'native', modules: [], logFile: join(tmpdir(), `${taskQueue}.log`) }],
    })).then(() => undefined, (err: unknown) => err);
    try {
      expect(failed).toBeInstanceOf(WorkflowFailedError);
      let at = failed as { message?: string; cause?: unknown };
      while (at.cause) at = at.cause as { message?: string; cause?: unknown };
      expect(asked).toEqual([{ kind: 'koala', clusterId: own.clusterId }]);
      expect(at.message).toMatch(/^Koala could not ready the GPUs of desk, which llm needs: the NVIDIA device plugin cannot run on desk: .*install NVIDIA's CDI support \(the NVIDIA Container Toolkit\), restart k3s there once it is installed, then set desk up again\./s);
    } finally {
      await access.kubectl(DESK, ['delete', 'daemonset', 'nvidia-device-plugin-daemonset', '-n', 'kube-system', '--ignore-not-found', '--wait=false']);
    }
  });

  it('stop a change of a vLLM app\'s model that Hugging Face does not have before anything is applied, saying so', async () => {
    const taskQueue = `model-sync-${Math.random().toString(36).slice(2, 8)}`;
    const failed = await (await worker(taskQueue)).runUntil(env.client.workflow.execute('executeSyncConfigWorkflow', {
      taskQueue, workflowId: `syncs-${taskQueue}`,
      args: [{ name: 'llm', namespace: 'llm-1a2b3c', clusterId: DESK.clusterId, reach: DESK, clusterName: 'desk', strategy: 'native', appType: 'vllm', vllmModel: 'acme/unknown', vllmGpuCount: 0, modelImage: STAND_IN_IMAGE, modelCacheHostPath: `/var/lib/rancher/koala-test-sync-${taskQueue}`, deploymentId: 'd1', storage: {}, logFile: join(tmpdir(), `${taskQueue}.log`) }],
    })).then(() => undefined, (err: unknown) => err);
    expect(failed).toBeInstanceOf(WorkflowFailedError);
    let at = failed as { message?: string; cause?: unknown };
    while (at.cause) at = at.cause as { message?: string; cause?: unknown };
    expect(at.message).toMatch(/Hugging Face answered 404/);
    expect((await access.kubectl(DESK, ['get', 'namespace', 'llm-1a2b3c', '--ignore-not-found', '-o', 'name'])).trim()).toBe('');
  });
});
