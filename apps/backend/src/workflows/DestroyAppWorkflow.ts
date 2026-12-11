import { patched, proxyActivities } from '@temporalio/workflow';
import type { DestroyAppArgs, DestroyAppResult } from '../activities/DestroyAppActivity.js';
import type { RevokeAppClientsArgs } from '../activities/AppSignInActivities.js';
import { LIVE_ACTIVITY } from '../platform/lib/activity-liveness.js';
import { ACTIVITY_RETRY } from '../platform/lib/activity-retry.js';
import { handedOver } from './handed-over.js';
import { onItsMachine, startMachineCluster, stopMachineClusterWhenIdle } from './machine-cluster.js';

const { DestroyAppActivity } = proxyActivities<{ DestroyAppActivity: (args: DestroyAppArgs) => Promise<DestroyAppResult> }>({ retry: ACTIVITY_RETRY, ...LIVE_ACTIVITY });
const { RevokeAppClientsActivity } = proxyActivities<{ RevokeAppClientsActivity: (args: RevokeAppClientsArgs) => Promise<void> }>({ retry: ACTIVITY_RETRY, ...LIVE_ACTIVITY });

export const REVOKE_APP_CLIENTS_PATCH = 'revoke-app-clients';

export async function executeDestroyAppWorkflow(args: DestroyAppArgs) {
  if (patched(REVOKE_APP_CLIENTS_PATCH) && args.deploymentRecordId) {
    await RevokeAppClientsActivity({ deploymentRecordId: args.deploymentRecordId });
  }
  return onItsMachine(args, () => destroyedApp(args));
}

async function destroyedApp(args: DestroyAppArgs) {
  const destroyed = await DestroyAppActivity(await handedOver(args, startMachineCluster));
  if (args.machine) await stopMachineClusterWhenIdle(args.machine, args.clusterId);
  return destroyed;
}
