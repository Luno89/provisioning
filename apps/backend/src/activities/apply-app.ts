import { standInGone, type ClusterAccess, type ExecuteOptions, type Reach } from '../infrastructure/index.js';
import type { ClusterSteps } from './cluster-steps.js';
import { applyWatched } from './watched-apply.js';

export interface AppApplied {
  what: string;
  reach: Reach;
  namespace: string;
  signal?: AbortSignal | undefined;
}

export async function applyApp(
  steps: { access: Pick<ClusterAccess, 'chartCluster' | 'kubectl'> } & Pick<ClusterSteps, 'infra'>,
  stack: string,
  options: Omit<ExecuteOptions, 'signal'>,
  { what, reach, namespace, signal }: AppApplied,
): Promise<void> {
  await steps.access.kubectl(reach, standInGone(namespace));
  await applyWatched(steps, stack, options, { what, reach, namespaces: [namespace], signal });
}
