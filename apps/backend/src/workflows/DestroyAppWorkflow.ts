import { ActivityFailure, ApplicationFailure, isCancellation, patched, proxyActivities } from '@temporalio/workflow';
import type { DestroyAppArgs, DestroyAppResult } from '../activities/DestroyAppActivity.js';
import type { RevokeAppClientsArgs } from '../activities/AppSignInActivities.js';
import { LIVE_ACTIVITY } from '../platform/lib/activity-liveness.js';
import { ACTIVITY_RETRY } from '../platform/lib/activity-retry.js';
import { handedOver } from './handed-over.js';
import { onItsMachine, startMachineCluster, stopMachineClusterWhenIdle } from './machine-cluster.js';

const { DestroyAppActivity } = proxyActivities<{ DestroyAppActivity: (args: DestroyAppArgs) => Promise<DestroyAppResult> }>({ retry: ACTIVITY_RETRY, ...LIVE_ACTIVITY });
const { RevokeAppClientsActivity } = proxyActivities<{ RevokeAppClientsActivity: (args: RevokeAppClientsArgs) => Promise<void> }>({ retry: ACTIVITY_RETRY, ...LIVE_ACTIVITY });

export const REVOKE_APP_CLIENTS_PATCH = 'revoke-app-clients';

export const signInLeft = (args: Pick<DestroyAppArgs, 'name' | 'clusterName'>, why: string): string =>
  `${args.name} is gone from ${args.clusterName}; only its sign-in at root is left, since root could not remove it: ${why}. Remove the app again once that is fixed`;

async function revoked(deploymentRecordId: string): Promise<string | undefined> {
  try {
    await RevokeAppClientsActivity({ deploymentRecordId });
    return undefined;
  } catch (err) {
    if (isCancellation(err) || !(err instanceof ActivityFailure)) throw err;
    return err.cause?.message ?? err.message;
  }
}

export async function executeDestroyAppWorkflow(args: DestroyAppArgs) {
  const left = patched(REVOKE_APP_CLIENTS_PATCH) && args.deploymentRecordId ? await revoked(args.deploymentRecordId) : undefined;
  const destroyed = await onItsMachine(args, () => destroyedApp(args));
  if (left !== undefined) throw ApplicationFailure.nonRetryable(signInLeft(args, left));
  return destroyed;
}

async function destroyedApp(args: DestroyAppArgs) {
  const destroyed = await DestroyAppActivity(await handedOver(args, startMachineCluster));
  if (args.machine) await stopMachineClusterWhenIdle(args.machine, args.clusterId);
  return destroyed;
}
