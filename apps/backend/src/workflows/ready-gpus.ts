import { proxyActivities } from '@temporalio/workflow';
import type { VerifyGpuRuntimeArgs } from '../activities/VerifyGpuRuntimeActivity.js';
import type { MachineOfCluster, Reach } from '../infrastructure/index.js';
import { LIVE_ACTIVITY } from '../platform/lib/activity-liveness.js';
import { ACTIVITY_RETRY } from '../platform/lib/activity-retry.js';
import { gpusToCheck, type GpuCheckAsked } from './gpu-check.js';

type Activities = { VerifyGpuRuntimeActivity: (args: VerifyGpuRuntimeArgs) => Promise<void> };

const once = proxyActivities<Activities>({ retry: { maximumAttempts: 1 }, ...LIVE_ACTIVITY });
const again = proxyActivities<Activities>({ retry: ACTIVITY_RETRY, ...LIVE_ACTIVITY });

export interface GpusToReady extends GpuCheckAsked {
  name: string;
  clusterId: string;
  clusterName: string;
  reach?: Reach | undefined;
  machine?: MachineOfCluster | undefined;
  gpuResource?: string | undefined;
  logFile?: string | undefined;
}

export async function readyGpus(args: GpusToReady): Promise<void> {
  const check = gpusToCheck(args);
  if (!check) return;
  await (check.startsWithout ? again : once).VerifyGpuRuntimeActivity({
    clusterId: args.clusterId, reach: args.reach, vendor: check.vendor, resource: args.gpuResource, count: check.count, machine: args.clusterName, app: args.name, device: args.machine, logFile: args.logFile,
    ...(check.startsWithout ? { startsWithout: true } : {}),
  });
}
