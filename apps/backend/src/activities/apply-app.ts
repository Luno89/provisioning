import { ApplicationFailure } from '@temporalio/common';
import { appStackName, nextcloudBeforeRoot, type Reach } from '../infrastructure/index.js';
import type { ClusterSteps } from './cluster-steps.js';
import { applyWatched } from './watched-apply.js';

export interface AppApplied {
  name: string;
  namespace: string;
  appType: string;
  clusterName: string;
  deploymentId: string;
  reach: Reach;
}

export async function applyApp(steps: Pick<ClusterSteps, 'access' | 'infra'>, app: AppApplied, options: { logFile: string; env: Record<string, string> }, signal?: AbortSignal): Promise<void> {
  const refused = await nextcloudBeforeRoot((args) => steps.access.kubectl(app.reach, args), app);
  if (refused) throw ApplicationFailure.nonRetryable(refused, 'NextcloudBeforeRoot');
  await applyWatched(steps, appStackName(app.clusterName, app.deploymentId), options, { what: app.name, reach: app.reach, namespaces: [app.namespace], signal });
}
