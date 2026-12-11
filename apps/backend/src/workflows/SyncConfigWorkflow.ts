import { patched, proxyActivities } from '@temporalio/workflow';
import type { SyncConfigArgs, SyncConfigResult } from '../activities/SyncConfigActivity.js';
import { runWorkloadWithSignIn } from './app-sign-in.js';
import { handedOver } from './handed-over.js';
import { onItsMachine, startMachineCluster } from './machine-cluster.js';
import { readyModel } from './ready-model.js';
import { LIVE_ACTIVITY } from '../platform/lib/activity-liveness.js';
import { ACTIVITY_RETRY } from '../platform/lib/activity-retry.js';

const { SyncConfigActivity } = proxyActivities<{ SyncConfigActivity: (args: SyncConfigArgs) => Promise<SyncConfigResult> }>({ retry: ACTIVITY_RETRY, ...LIVE_ACTIVITY });

export const MODELS_READY_ON_SYNC_PATCH = 'models-ready-on-sync';
export const APP_SIGN_IN_SYNC_PATCH = 'app-sign-in-sync';

export function executeSyncConfigWorkflow(given: SyncConfigArgs) {
  return onItsMachine(given, () => synced(given));
}

async function synced(given: SyncConfigArgs) {
  const args = await handedOver(given, startMachineCluster);
  return runWorkloadWithSignIn(
    patched(APP_SIGN_IN_SYNC_PATCH),
    args,
    () => (patched(MODELS_READY_ON_SYNC_PATCH) ? readyModel(args) : Promise.resolve(false)),
    (next) => SyncConfigActivity(next),
  );
}
