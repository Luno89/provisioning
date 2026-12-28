import { proxyActivities, sleep, log } from '@temporalio/workflow';
import type { CrashTries } from '@koala/provision';
import type { CheckWorkloadArgs, CheckWorkloadResult, ServerCrashes } from '../activities/CheckWorkloadActivity.js';
import { LIVE_ACTIVITY } from '../platform/lib/activity-liveness.js';
import { ACTIVITY_RETRY } from '../platform/lib/activity-retry.js';

const { CheckWorkloadActivity } = proxyActivities<{
  CheckWorkloadActivity: (args: CheckWorkloadArgs) => Promise<CheckWorkloadResult>;
}>({ retry: ACTIVITY_RETRY, ...LIVE_ACTIVITY });

const SOON_LOOKS = 24;

export interface WorkloadVerdict {
  workload: 'healthy' | 'unhealthy';
  workloadReason: string;
  serverStopped?: true;
}

export async function awaitWorkload(args: CheckWorkloadArgs): Promise<WorkloadVerdict> {
  const name = args.namespace ?? args.name;
  let looks = 0;
  let told: string | undefined;
  let tries: CrashTries | undefined;
  let crashes: ServerCrashes | undefined;
  for (;;) {
    const checked = await CheckWorkloadActivity({ ...args, ...(told === undefined ? {} : { told }), ...(tries === undefined ? {} : { tries }), ...(crashes === undefined ? {} : { crashes }) });
    const { health, reason } = checked;
    tries = checked.tries ?? tries;
    crashes = checked.crashes ?? crashes;

    if (health === 'healthy') {
      log.info(`Workload for ${name} is running`);
      return { workload: 'healthy', workloadReason: reason };
    }
    if (health === 'unhealthy') {
      log.warn(`Workload for ${name} is not running: ${reason}`);
      return { workload: 'unhealthy', workloadReason: reason, ...(checked.serverStopped ? { serverStopped: true as const } : {}) };
    }
    if (health === 'unknown' && reason !== told) log.warn(`Workload for ${name} cannot be read yet, so it is asked again: ${reason}`);
    told = reason;
    looks += 1;
    await sleep(looks <= SOON_LOOKS ? '5 seconds' : '30 seconds');
  }
}
