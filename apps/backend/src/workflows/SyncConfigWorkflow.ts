import { patched, proxyActivities } from '@temporalio/workflow';
import type { PushOpenWebUiSettingsArgs } from '../activities/PushOpenWebUiSettingsActivity.js';
import type { ResizeDiskArgs, ResizeDiskResult } from '../activities/ResizeDiskActivity.js';
import type { SyncConfigArgs, SyncConfigResult } from '../activities/SyncConfigActivity.js';
import { runWorkloadWithSignIn } from './app-sign-in.js';
import { awaitWorkload } from './await-workload.js';
import { handedOver } from './handed-over.js';
import { onItsMachine, startMachineCluster } from './machine-cluster.js';
import { readyGpus } from './ready-gpus.js';
import { readyModel } from './ready-model.js';
import { LIVE_ACTIVITY } from '../platform/lib/activity-liveness.js';
import { ACTIVITY_RETRY } from '../platform/lib/activity-retry.js';

const { SyncConfigActivity, PushOpenWebUiSettingsActivity, ResizeDiskActivity } = proxyActivities<{
  SyncConfigActivity: (args: SyncConfigArgs) => Promise<SyncConfigResult>;
  PushOpenWebUiSettingsActivity: (args: PushOpenWebUiSettingsArgs) => Promise<void>;
  ResizeDiskActivity: (args: ResizeDiskArgs) => Promise<ResizeDiskResult>;
}>({ retry: ACTIVITY_RETRY, ...LIVE_ACTIVITY });

export const RESIZE_THROUGH_SYNC_PATCH = 'resize-through-sync';

export const MODELS_READY_ON_SYNC_PATCH = 'models-ready-on-sync';
export const GPUS_READIED_ON_SYNC_PATCH = 'gpus-readied-on-sync';
export const APP_SIGN_IN_SYNC_PATCH = 'app-sign-in-sync';
export const OPEN_WEBUI_PUSH_ON_ITS_OWN_PATCH = 'open-webui-push-on-its-own';

const pushesWebSearch = (args: SyncConfigArgs): boolean =>
  args.appType === 'openwebui' && (args.webuiEnableWebSearch !== undefined || args.webuiWebSearchEngine !== undefined || args.webuiWebSearchApiKey !== undefined);

export function executeSyncConfigWorkflow(given: SyncConfigArgs) {
  return onItsMachine(given, () => synced(given));
}

export function executeResizeDiskWorkflow(given: SyncConfigArgs) {
  return onItsMachine(given, () => (given.growing && patched(RESIZE_THROUGH_SYNC_PATCH) ? synced(given) : resizedAsBegun(given)));
}

async function resizedAsBegun(given: SyncConfigArgs) {
  const args = await handedOver(given, startMachineCluster);
  const result = await ResizeDiskActivity(args);
  const verdict = await awaitWorkload({ name: args.name, namespace: args.namespace, clusterId: args.clusterId, reach: args.reach, logFile: args.logFile });
  return { ...result, ...verdict };
}

async function synced(given: SyncConfigArgs) {
  const args = await handedOver(given, startMachineCluster);
  return runWorkloadWithSignIn(
    patched(APP_SIGN_IN_SYNC_PATCH),
    args,
    async () => {
      if (patched(GPUS_READIED_ON_SYNC_PATCH)) await readyGpus(args);
      return patched(MODELS_READY_ON_SYNC_PATCH) ? readyModel(args) : false;
    },
    async (next) => {
      const result = await SyncConfigActivity(next);
      if (pushesWebSearch(args) && patched(OPEN_WEBUI_PUSH_ON_ITS_OWN_PATCH)) {
        await PushOpenWebUiSettingsActivity({
          name: args.name, namespace: result.namespace, clusterId: args.clusterId, reach: args.reach,
          webuiEnableWebSearch: args.webuiEnableWebSearch, webuiWebSearchEngine: args.webuiWebSearchEngine, webuiWebSearchApiKey: args.webuiWebSearchApiKey,
        });
      }
      return result;
    },
    { signInOnly: args.signInOnly },
  );
}
