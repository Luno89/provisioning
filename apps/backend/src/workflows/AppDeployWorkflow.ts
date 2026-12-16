import { patched, proxyActivities } from '@temporalio/workflow';
import { handedOver } from './handed-over.js';
import type { DeployAppArgs, DeployAppResult } from '../activities/DeployAppActivity.js';
import type { VerifyGpuRuntimeArgs } from '../activities/VerifyGpuRuntimeActivity.js';
import { runWorkloadWithSignIn } from './app-sign-in.js';
import { onItsMachine, startMachineCluster } from './machine-cluster.js';
import { readyModel } from './ready-model.js';
import { LIVE_ACTIVITY } from '../platform/lib/activity-liveness.js';
import { ACTIVITY_RETRY } from '../platform/lib/activity-retry.js';

const { DeployAppActivity } = proxyActivities<{ DeployAppActivity: (args: DeployAppArgs) => Promise<DeployAppResult> }>({ retry: ACTIVITY_RETRY, ...LIVE_ACTIVITY });
const { VerifyGpuRuntimeActivity } = proxyActivities<{ VerifyGpuRuntimeActivity: (args: VerifyGpuRuntimeArgs) => Promise<void> }>({ retry: { maximumAttempts: 1 }, ...LIVE_ACTIVITY });

export const GPUS_READIED_PATCH = 'gpus-readied';
export const APP_SIGN_IN_PATCH = 'app-sign-in';

export function executeDeployAppWorkflow(given: DeployAppArgs) {
  return onItsMachine(given, () => deployed(given));
}

async function deployed(given: DeployAppArgs) {
  const args = await handedOver(given, startMachineCluster);
  if (patched(GPUS_READIED_PATCH)) {
    const gpuApp = args.appType === 'tabbyapi' || args.appType === 'vllm' || args.appType === 'radiance';
    const count = args.appType === 'tabbyapi' ? args.tabbyGpuCount : args.appType === 'radiance' ? args.radianceGpuCount : args.vllmGpuCount;
    const vendor = args.appType === 'tabbyapi' ? 'nvidia' : args.appType === 'radiance' ? 'amd' : args.vllmGpuVendor;
    if (gpuApp && count !== 0) {
      await VerifyGpuRuntimeActivity({ clusterId: args.clusterId, reach: args.reach, vendor, resource: args.gpuResource, count, machine: args.clusterName, app: args.name, device: args.machine, logFile: args.logFile });
    }
  } else if (args.appType === 'tabbyapi' && (args.tabbyGpuCount === undefined || args.tabbyGpuCount > 0)) {
    await VerifyGpuRuntimeActivity({ clusterId: args.clusterId, reach: args.reach, vendor: 'nvidia' });
  } else if (
    args.appType === 'vllm'
    && (args.vllmGpuCount === undefined || args.vllmGpuCount > 0)
    && (args.vllmGpuVendor || 'nvidia') === 'nvidia'
  ) {
    await VerifyGpuRuntimeActivity({ clusterId: args.clusterId, reach: args.reach, vendor: 'nvidia' });
  }

  return runWorkloadWithSignIn(
    patched(APP_SIGN_IN_PATCH),
    args,
    () => readyModel(args),
    (next) => DeployAppActivity(next),
  );
}
