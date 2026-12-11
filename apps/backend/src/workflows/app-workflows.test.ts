import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeployAppArgs } from '../activities/DeployAppActivity.js';
import type { DestroyAppArgs } from '../activities/DestroyAppActivity.js';
import type { SyncConfigArgs } from '../activities/SyncConfigActivity.js';
import type { Reach, SignInBundle } from '../infrastructure/index.js';

const temporal = vi.hoisted(() => ({
  called: [] as Array<{ activity: string; args: Record<string, unknown> }>,
  answers: {} as Record<string, (args: Record<string, unknown>) => unknown>,
  unpatched: new Set<string>(),
}));

vi.mock('@temporalio/workflow', async () => ({
  proxyActivities: () => new Proxy({}, {
    get: (_target, activity: string) => async (args: Record<string, unknown>) => {
      temporal.called.push({ activity, args });
      const answer = temporal.answers[activity];
      if (!answer) throw new Error(`the workflow ran ${activity}, which the test does not answer`);
      return answer(args);
    },
  }),
  patched: (id: string) => !temporal.unpatched.has(id),
  sleep: async () => undefined,
  log: { info: () => undefined, warn: () => undefined },
  ApplicationFailure: (await import('@temporalio/common')).ApplicationFailure,
}));

const { executeDeployAppWorkflow } = await import('./AppDeployWorkflow.js');
const { executeSyncConfigWorkflow } = await import('./SyncConfigWorkflow.js');
const { executeDestroyAppWorkflow } = await import('./DestroyAppWorkflow.js');

const REACH = { clusterId: 'machine-desk', kind: 'koala' } as Reach;
const BUNDLE: SignInBundle = { secretName: 'odoo-sign-in', secretData: { KOALA_OIDC_CLIENT_ID: 'app-sso-1' }, env: [], mounts: [], afterReady: [{ kind: 'exec', container: 'odoo', command: ['koala-sign-in-setup'] }] };
const DEPLOY = { name: 'shop', namespace: 'shop-1a2b3c', deploymentRecordId: 'dep-1', clusterId: 'machine-desk', clusterName: 'desk', provider: 'machine', strategy: 'native', appType: 'odoo', odooRepo: '', odooTag: '', dbRepo: '', dbTag: '', logFile: '/logs/shop.log', reach: REACH } as unknown as DeployAppArgs;

const ran = (): string[] => temporal.called.map((call) => call.activity);
const argsOf = (activity: string): Record<string, unknown> | undefined => temporal.called.find((call) => call.activity === activity)?.args;

const healthy = () => ({ health: 'healthy', reason: '' });

beforeEach(() => {
  temporal.called = [];
  temporal.unpatched = new Set();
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
    expect(temporal.called.filter((call) => call.activity === 'DeployAppActivity')[1]?.args).not.toHaveProperty('signInBundle');
  });

  it('carries on a deploy a release before sign-in through Koala started, making no sign-in in it', async () => {
    temporal.unpatched = new Set(['app-sign-in', 'gpus-readied']);
    await executeDeployAppWorkflow(DEPLOY);
    expect(ran()).toEqual(['DeployAppActivity', 'CheckWorkloadActivity']);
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
});

describe('removing an app', () => {
  const DESTROY: DestroyAppArgs = { name: 'shop', namespace: 'shop-1a2b3c', deploymentRecordId: 'dep-1', clusterId: 'machine-desk', clusterName: 'desk', strategy: 'native', appType: 'odoo', logFile: '/logs/shop.log', reach: REACH };

  it('revokes its sign-in and API clients at root before it removes the app', async () => {
    expect(await executeDestroyAppWorkflow(DESTROY)).toEqual({ status: 'destroyed' });
    expect(ran()).toEqual(['RevokeAppClientsActivity', 'DestroyAppActivity']);
    expect(argsOf('RevokeAppClientsActivity')).toEqual({ deploymentRecordId: 'dep-1' });
  });

  it('revokes nothing for an app with no record of its own', async () => {
    const { deploymentRecordId: _none, ...unrecorded } = DESTROY;
    await executeDestroyAppWorkflow(unrecorded);
    expect(ran()).toEqual(['DestroyAppActivity']);
  });
});
