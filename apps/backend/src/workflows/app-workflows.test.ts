import { beforeEach, describe, expect, it, vi } from 'vitest';
import { activityFailed, argsOf, ran, resetTemporal, temporal, untilCancelled } from './testing/workflow-api.js';
import type { DeployAppArgs } from '../activities/DeployAppActivity.js';
import type { DestroyAppArgs } from '../activities/DestroyAppActivity.js';
import type { SyncConfigArgs } from '../activities/SyncConfigActivity.js';
import type { Reach, SignInBundle } from '../infrastructure/index.js';

vi.mock('@temporalio/workflow', async () => (await import('./testing/workflow-api.js')).workflowApi);

const { executeDeployAppWorkflow } = await import('./AppDeployWorkflow.js');
const { executeSyncConfigWorkflow } = await import('./SyncConfigWorkflow.js');
const { executeDestroyAppWorkflow } = await import('./DestroyAppWorkflow.js');

const REACH = { clusterId: 'machine-desk', kind: 'koala' } as Reach;
const BUNDLE: SignInBundle = { secretName: 'odoo-sign-in', secretData: { KOALA_OIDC_CLIENT_ID: 'app-sso-1' }, env: [], mounts: [], afterReady: [{ kind: 'exec', container: 'odoo', command: ['koala-sign-in-setup'] }] };
const DEPLOY = { name: 'shop', namespace: 'shop-1a2b3c', deploymentRecordId: 'dep-1', clusterId: 'machine-desk', clusterName: 'desk', strategy: 'native', appType: 'odoo', odooRepo: '', odooTag: '', dbRepo: '', dbTag: '', logFile: '/logs/shop.log', reach: REACH } as unknown as DeployAppArgs;

const healthy = () => ({ health: 'healthy', reason: '' });

beforeEach(() => {
  resetTemporal();
  temporal.answers = {
    EnsureAppSignInActivity: () => ({ bundle: BUNDLE }),
    DeployAppActivity: () => ({ status: 'running', msg: 'deployed', displayUrl: 'https://shop-luno.koala.dev' }),
    SyncConfigActivity: () => ({ status: 'running', msg: 'synced' }),
    CheckWorkloadActivity: healthy,
    ApplyAppSignInActivity: () => undefined,
    RevokeAppClientsActivity: () => undefined,
    DestroyAppActivity: () => ({ status: 'destroyed' }),
  };
});

describe('deploying an app that signs its owner in through Koala', () => {
  it('makes its sign-in first, hands it to the deploy, and sets it up inside the app once the app runs', async () => {
    const outcome = await executeDeployAppWorkflow(DEPLOY);
    expect(ran()).toEqual(['EnsureAppSignInActivity', 'DeployAppActivity', 'CheckWorkloadActivity', 'ApplyAppSignInActivity']);
    expect(argsOf('EnsureAppSignInActivity')).toEqual({ deploymentRecordId: 'dep-1' });
    expect(argsOf('DeployAppActivity')).toMatchObject({ name: 'shop', signInBundle: BUNDLE, modelPreDownloaded: false });
    expect(argsOf('ApplyAppSignInActivity')).toEqual({ deploymentRecordId: 'dep-1', namespace: 'shop-1a2b3c', clusterId: 'machine-desk', reach: REACH, kubeconfig: undefined, bundle: BUNDLE });
    expect(outcome).toEqual({ status: 'running', msg: 'deployed', displayUrl: 'https://shop-luno.koala.dev', workload: 'healthy', workloadReason: '' });
  });

  it('tells the app\'s page why sign-in was not set up when the app never came up', async () => {
    temporal.answers.CheckWorkloadActivity = () => ({ health: 'unhealthy', reason: 'shop-a: CrashLoopBackOff, on 3 tries' });
    const outcome = await executeDeployAppWorkflow(DEPLOY);
    expect(argsOf('ApplyAppSignInActivity')).toMatchObject({ deploymentRecordId: 'dep-1', notUp: 'shop-a: CrashLoopBackOff, on 3 tries' });
    expect(outcome).toMatchObject({ workload: 'unhealthy', workloadReason: 'shop-a: CrashLoopBackOff, on 3 tries' });
  });

  it('sets nothing up inside an app whose sign-in needs no step there, nor for an app with no sign-in through Koala', async () => {
    temporal.answers.EnsureAppSignInActivity = () => ({ bundle: { ...BUNDLE, afterReady: [] } });
    await executeDeployAppWorkflow(DEPLOY);
    temporal.answers.EnsureAppSignInActivity = () => ({});
    await executeDeployAppWorkflow({ ...DEPLOY, appType: 'wordpress' });
    expect(ran().filter((activity) => activity === 'ApplyAppSignInActivity')).toEqual([]);
    expect(temporal.called.filter((call) => call.activity === 'DeployAppActivity')[1]?.args[0]).not.toHaveProperty('signInBundle');
  });

  it('carries on a deploy a release before sign-in through Koala started, making no sign-in in it', async () => {
    temporal.unpatched = new Set(['app-sign-in', 'gpus-readied']);
    await executeDeployAppWorkflow(DEPLOY);
    expect(ran()).toEqual(['DeployAppActivity', 'CheckWorkloadActivity']);
  });
});

describe('deploying a model server', () => {
  it('checks the machine\'s GPUs under the resource the deploy decided, naming the app and the machine Koala would set up if they are not readied', async () => {
    temporal.answers.VerifyGpuRuntimeActivity = () => undefined;
    temporal.answers.DownloadModelActivity = () => ({ status: 'downloaded' });
    temporal.answers.AwaitMachineRemovedActivity = () => untilCancelled();
    temporal.answers.MachineClusterActivity = (op: { kind: string }) => (op.kind === 'start' ? { state: 'running', kubeconfig: 'apiVersion: v1' } : { state: 'stopped' });
    temporal.answers.EngineMachineClusterStartedActivity = () => undefined;
    const device = { deviceId: 'device-desk', name: 'desk' };
    await executeDeployAppWorkflow({ ...DEPLOY, reach: undefined, machine: device, appType: 'vllm', vllmModel: 'org/model', vllmGpuCount: 1, vllmGpuVendor: 'amd', gpuResource: 'amd.com/gpu-ai-pro-r9700' } as DeployAppArgs);
    expect(argsOf('VerifyGpuRuntimeActivity')).toEqual({ clusterId: 'machine-desk', reach: { clusterId: 'machine-desk', kind: 'machine', kubeconfig: 'apiVersion: v1' }, vendor: 'amd', resource: 'amd.com/gpu-ai-pro-r9700', count: 1, machine: 'desk', app: 'shop', device, logFile: '/logs/shop.log' });
  });

  it('downloads the model and watches the server start on the app\'s own record, so its page shows how far each is', async () => {
    temporal.answers.VerifyGpuRuntimeActivity = () => undefined;
    temporal.answers.DownloadModelActivity = () => ({ status: 'downloaded' });
    await executeDeployAppWorkflow({ ...DEPLOY, appType: 'vllm', vllmModel: 'org/model', vllmGpuCount: 1, vllmGpuVendor: 'amd', gpuResource: 'amd.com/gpu-ai-pro-r9700', modelCacheHostPath: '/var/lib/rancher/vllm-model-cache', modelCacheOwner: { uid: 1000, gid: 1001 }, modelImage: 'vllm/vllm-openai:v1' } as DeployAppArgs);
    expect(argsOf('DownloadModelActivity')).toMatchObject({ deploymentRecordId: 'dep-1', modelRepo: 'org/model', cacheOwner: { uid: 1000, gid: 1001 } });
    expect(argsOf('CheckWorkloadActivity')).toMatchObject({ deploymentRecordId: 'dep-1', appType: 'vllm' });
  });

  it('checks Radiance\'s AMD card, then downloads its model in the download image, since Radiance\'s own holds no Python, before Radiance loads it from disk', async () => {
    temporal.answers.VerifyGpuRuntimeActivity = () => undefined;
    temporal.answers.DownloadModelActivity = () => ({ status: 'downloaded' });
    await executeDeployAppWorkflow({ ...DEPLOY, appType: 'radiance', radianceModel: 'org/model', radianceFile: 'model-iq8r.rad', radianceGpuCount: 1, gpuResource: 'amd.com/gpu-ai-pro-r9700', modelCacheHostPath: '/var/lib/rancher/radiance-model-cache', modelImage: 'stilldeadcode/radiance:2.10.0', downloadImage: 'python:3.13.11-slim', radianceHfToken: 'hf_mine', radianceApiKey: 'rad-key' } as DeployAppArgs);
    expect(argsOf('VerifyGpuRuntimeActivity')).toMatchObject({ vendor: 'amd', resource: 'amd.com/gpu-ai-pro-r9700', count: 1 });
    expect(argsOf('DownloadModelActivity')).toMatchObject({ image: 'python:3.13.11-slim', modelRepo: 'org/model', file: 'model-iq8r.rad', hfToken: 'hf_mine', cacheHostPath: '/var/lib/rancher/radiance-model-cache' });
    expect(argsOf('DeployAppActivity')).toMatchObject({ appType: 'radiance', modelPreDownloaded: true });
    expect(argsOf('CheckWorkloadActivity')).toMatchObject({ appType: 'radiance', radianceApiKey: 'rad-key' });
  });
});

describe('an Immich whose owner picked a GPU', () => {
  const PICKED = { appType: 'immich', immichGpu: 'nvidia', gpuResource: 'nvidia.com/gpu' } as const;
  const READIED = { vendor: 'nvidia', resource: 'nvidia.com/gpu', count: 1, app: 'shop', machine: 'desk', startsWithout: true };

  it('has its machine\'s GPUs readied without waiting on them, on a deploy and on a change of its settings alike', async () => {
    temporal.answers.VerifyGpuRuntimeActivity = () => undefined;
    await executeDeployAppWorkflow({ ...DEPLOY, ...PICKED } as DeployAppArgs);
    expect(argsOf('VerifyGpuRuntimeActivity')).toMatchObject(READIED);
    temporal.called = [];
    await executeSyncConfigWorkflow({ ...DEPLOY, ...PICKED } as unknown as SyncConfigArgs);
    expect(ran()).toEqual(['EnsureAppSignInActivity', 'VerifyGpuRuntimeActivity', 'SyncConfigActivity', 'CheckWorkloadActivity', 'ApplyAppSignInActivity']);
    expect(argsOf('VerifyGpuRuntimeActivity')).toMatchObject(READIED);
  });

  it('checks no GPU on the CPU, nor in a settings change begun before Koala readied them', async () => {
    await executeSyncConfigWorkflow({ ...DEPLOY, appType: 'immich', immichGpu: 'none' } as unknown as SyncConfigArgs);
    temporal.unpatched = new Set(['gpus-readied-on-sync']);
    await executeSyncConfigWorkflow({ ...DEPLOY, ...PICKED } as unknown as SyncConfigArgs);
    expect(ran()).not.toContain('VerifyGpuRuntimeActivity');
  });

  it('runs, saying which part of it does not, while its photo recognition waits for the GPU', async () => {
    temporal.answers.VerifyGpuRuntimeActivity = () => undefined;
    const why = 'photo recognition is not running: immich-machine-learning-a waits for room: 0/1 nodes are available: 1 Insufficient nvidia.com/gpu.';
    temporal.answers.CheckWorkloadActivity = () => ({ health: 'healthy', reason: why });
    expect(await executeDeployAppWorkflow({ ...DEPLOY, ...PICKED } as DeployAppArgs)).toMatchObject({ workload: 'healthy', workloadReason: why });
    expect(argsOf('ApplyAppSignInActivity')).not.toHaveProperty('notUp');
  });
});

describe('changing the settings of a model server', () => {
  const CHANGED = { ...DEPLOY, appType: 'vllm', vllmModel: 'org/model', vllmGpuCount: 2, vllmGpuVendor: 'amd', gpuResource: 'amd.com/gpu-ai-pro-r9700' } as unknown as SyncConfigArgs;

  it('checks that the machine advertises the GPUs asked for as a deploy does, before it changes anything', async () => {
    temporal.answers.VerifyGpuRuntimeActivity = () => undefined;
    await executeDeployAppWorkflow(CHANGED as unknown as DeployAppArgs);
    const onDeploy = argsOf('VerifyGpuRuntimeActivity');
    temporal.called = [];
    await executeSyncConfigWorkflow(CHANGED);
    expect(ran()).toEqual(['EnsureAppSignInActivity', 'VerifyGpuRuntimeActivity', 'SyncConfigActivity', 'CheckWorkloadActivity', 'ApplyAppSignInActivity']);
    expect(argsOf('VerifyGpuRuntimeActivity')).toEqual(onDeploy);
    expect(onDeploy).toMatchObject({ vendor: 'amd', resource: 'amd.com/gpu-ai-pro-r9700', count: 2, machine: 'desk', app: 'shop' });
  });

  it('leaves the running server as it is when the machine cannot give them, saying why', async () => {
    temporal.answers.VerifyGpuRuntimeActivity = () => { throw activityFailed('the AMD device plugin cannot run on desk'); };
    await expect(executeSyncConfigWorkflow(CHANGED)).rejects.toThrow();
    expect(ran()).toContain('VerifyGpuRuntimeActivity');
    expect(ran()).not.toContain('SyncConfigActivity');
  });

  it('carries on a change begun before Koala checked them, without the check', async () => {
    temporal.unpatched = new Set(['gpus-readied-on-sync']);
    await executeSyncConfigWorkflow(CHANGED);
    expect(ran()).toEqual(['EnsureAppSignInActivity', 'SyncConfigActivity', 'CheckWorkloadActivity', 'ApplyAppSignInActivity']);
  });
});

describe('syncing an app\'s config', () => {
  it('makes its sign-in again and sets it up in the namespace named from the app when none was recorded', async () => {
    const sync = { name: 'My  Shop!', deploymentRecordId: 'dep-1', clusterId: 'machine-desk', clusterName: 'desk', strategy: 'native', appType: 'odoo', reach: REACH } as unknown as SyncConfigArgs;
    const outcome = await executeSyncConfigWorkflow(sync);
    expect(ran()).toEqual(['EnsureAppSignInActivity', 'SyncConfigActivity', 'CheckWorkloadActivity', 'ApplyAppSignInActivity']);
    expect(argsOf('SyncConfigActivity')).toMatchObject({ signInBundle: BUNDLE, modelPreDownloaded: false });
    expect(argsOf('ApplyAppSignInActivity')).toMatchObject({ namespace: 'my-shop', bundle: BUNDLE });
    expect(outcome).toMatchObject({ status: 'running', workload: 'healthy' });
  });

  it('passes modelCacheOwner into DownloadModelActivity when syncing a model server', async () => {
    temporal.answers.DownloadModelActivity = () => ({ skipped: false, modelDir: '/var/lib/rancher/vllm-model-cache/org-model' });
    temporal.answers.VerifyGpuRuntimeActivity = () => undefined;
    const sync = { name: 'llm', namespace: 'llm-1a2b3c', deploymentRecordId: 'dep-1', clusterId: 'machine-desk', clusterName: 'desk', strategy: 'native', appType: 'vllm', vllmModel: 'org/model', vllmGpuCount: 1, vllmGpuVendor: 'nvidia', gpuResource: 'nvidia.com/gpu', modelCacheHostPath: '/var/lib/rancher/vllm-model-cache', modelCacheOwner: { uid: 1000, gid: 1001 }, modelImage: 'vllm/vllm-openai:v1', reach: REACH } as unknown as SyncConfigArgs;
    await executeSyncConfigWorkflow(sync);
    expect(argsOf('DownloadModelActivity')).toMatchObject({ modelRepo: 'org/model', cacheOwner: { uid: 1000, gid: 1001 } });
  });
});

describe('bringing only an app\'s sign-in up to date, as Koala does when it starts', () => {
  const FOLLOW = { ...DEPLOY, signInOnly: true } as unknown as SyncConfigArgs;

  it('sets it up in the running app without applying or restarting it, when the app already carries what it needs', async () => {
    temporal.answers.AppCarriesSignInActivity = () => true;
    const outcome = await executeSyncConfigWorkflow(FOLLOW);
    expect(ran()).toEqual(['EnsureAppSignInActivity', 'AppCarriesSignInActivity', 'CheckWorkloadActivity', 'ApplyAppSignInActivity']);
    expect(argsOf('AppCarriesSignInActivity')).toEqual({ namespace: 'shop-1a2b3c', clusterId: 'machine-desk', reach: REACH, bundle: BUNDLE });
    expect(outcome).toMatchObject({ workload: 'healthy' });
  });

  it('applies the app again when its pod has to be given something it does not hold', async () => {
    temporal.answers.AppCarriesSignInActivity = () => false;
    await executeSyncConfigWorkflow(FOLLOW);
    expect(ran()).toEqual(['EnsureAppSignInActivity', 'AppCarriesSignInActivity', 'SyncConfigActivity', 'CheckWorkloadActivity', 'ApplyAppSignInActivity']);
    expect(argsOf('SyncConfigActivity')).toMatchObject({ signInBundle: BUNDLE });
  });

  it('leaves alone an app that turns out to have no sign-in to give', async () => {
    temporal.answers.EnsureAppSignInActivity = () => ({});
    await executeSyncConfigWorkflow(FOLLOW);
    expect(ran()).toEqual(['EnsureAppSignInActivity', 'CheckWorkloadActivity']);
  });
});

describe('removing an app', () => {
  const DESTROY: DestroyAppArgs = { name: 'shop', namespace: 'shop-1a2b3c', deploymentRecordId: 'dep-1', clusterId: 'machine-desk', clusterName: 'desk', strategy: 'native', appType: 'odoo', logFile: '/logs/shop.log', reach: REACH };

  it('revokes its sign-in and API clients at root before it removes the app', async () => {
    expect(await executeDestroyAppWorkflow(DESTROY)).toEqual({ status: 'destroyed' });
    expect(ran()).toEqual(['RevokeAppClientsActivity', 'DestroyAppActivity']);
    expect(argsOf('RevokeAppClientsActivity')).toEqual({ deploymentRecordId: 'dep-1' });
  });

  it('still removes the app when root will not remove its sign-in, and fails saying the app is gone and only its sign-in at root is left, and why', async () => {
    const why = 'root refused this instance\'s registration code (it was used, or a newer one replaced it), and does not know its key: run the command from My Machines again on the machine that holds your Koala';
    temporal.answers.RevokeAppClientsActivity = () => { throw activityFailed(why); };
    await expect(executeDestroyAppWorkflow(DESTROY)).rejects.toThrow(`shop is gone from desk; only its sign-in at root is left, since root could not remove it: ${why}. Remove the app again once that is fixed`);
    expect(ran()).toEqual(['RevokeAppClientsActivity', 'DestroyAppActivity']);
  });

  it('revokes nothing for an app with no record of its own', async () => {
    const { deploymentRecordId: _none, ...unrecorded } = DESTROY;
    await executeDestroyAppWorkflow(unrecorded);
    expect(ran()).toEqual(['DestroyAppActivity']);
  });
});
