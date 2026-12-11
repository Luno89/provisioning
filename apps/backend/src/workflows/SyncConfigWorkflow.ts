import { patched, proxyActivities } from '@temporalio/workflow';
import type { SyncConfigArgs, SyncConfigResult } from '../activities/SyncConfigActivity.js';
import type { ApplyAppSignInArgs, EnsureAppSignInArgs, EnsureAppSignInResult } from '../activities/AppSignInActivities.js';
import { awaitWorkload } from './await-workload.js';
import { handedOver } from './handed-over.js';
import { startMachineCluster } from './machine-cluster.js';
import { readyModel } from './ready-model.js';
import { LIVE_ACTIVITY } from '../platform/lib/activity-liveness.js';
import { ACTIVITY_RETRY } from '../platform/lib/activity-retry.js';

const { SyncConfigActivity } = proxyActivities<{ SyncConfigActivity: (args: SyncConfigArgs) => Promise<SyncConfigResult> }>({ retry: ACTIVITY_RETRY, ...LIVE_ACTIVITY });
const { EnsureAppSignInActivity, ApplyAppSignInActivity } = proxyActivities<{
  EnsureAppSignInActivity: (args: EnsureAppSignInArgs) => Promise<EnsureAppSignInResult>;
  ApplyAppSignInActivity: (args: ApplyAppSignInArgs) => Promise<void>;
}>({ retry: ACTIVITY_RETRY, ...LIVE_ACTIVITY });

export const MODELS_READY_ON_SYNC_PATCH = 'models-ready-on-sync';
export const APP_SIGN_IN_SYNC_PATCH = 'app-sign-in-sync';

export async function executeSyncConfigWorkflow(given: SyncConfigArgs) {
  const args = await handedOver(given, startMachineCluster);
  const withSignIn = patched(APP_SIGN_IN_SYNC_PATCH);
  const ensured = withSignIn && args.deploymentRecordId
    ? await EnsureAppSignInActivity({ deploymentRecordId: args.deploymentRecordId })
    : {};
  const modelPreDownloaded = patched(MODELS_READY_ON_SYNC_PATCH) ? await readyModel(args) : false;
  const result = await SyncConfigActivity({
    ...args,
    modelPreDownloaded,
    ...(ensured.bundle ? { signInBundle: ensured.bundle } : {}),
  });
  const verdict = await awaitWorkload({ name: args.name, namespace: args.namespace, clusterId: args.clusterId, reach: args.reach, logFile: args.logFile });
  if (withSignIn && ensured.bundle && ensured.bundle.afterReady.length > 0) {
    const namespace = args.namespace ?? args.name.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
    await ApplyAppSignInActivity({
      deploymentRecordId: args.deploymentRecordId,
      namespace,
      clusterId: args.clusterId,
      reach: args.reach,
      bundle: ensured.bundle,
    });
  }
  return { ...result, ...verdict };
}
