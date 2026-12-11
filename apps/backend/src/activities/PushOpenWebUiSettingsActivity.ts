import { Context } from '@temporalio/activity';
import { ignore } from '@koala/engine-core/failures';
import { pushOpenWebUiWebSearchConfig, type Reach } from '../infrastructure/index.js';
import type { ClusterSteps } from './cluster-steps.js';
import { handedReach } from './handed-reach.js';
import { finalWhenCannotRollOut, untilRolledOut } from './watched-apply.js';

export interface PushOpenWebUiSettingsArgs {
  name: string;
  namespace: string;
  clusterId: string;
  reach?: Reach | undefined;
  webuiEnableWebSearch?: boolean | undefined;
  webuiWebSearchEngine?: string | undefined;
  webuiWebSearchApiKey?: string | undefined;
}

const beat = (): void => {
  try {
    Context.current().heartbeat();
  } catch (failure) {
    ignore('outside an activity, as in a test, there is nobody to tell it still runs')(failure);
  }
};

export async function PushOpenWebUiSettingsActivity(args: PushOpenWebUiSettingsArgs, steps: Pick<ClusterSteps, 'access'>): Promise<void> {
  const reach = handedReach(args);
  await untilRolledOut(steps, { what: 'deployment/open-webui', reach, namespaces: [args.namespace], workload: 'deployment/open-webui', beat }).catch(finalWhenCannotRollOut);
  await pushOpenWebUiWebSearchConfig((argv) => steps.access.kubectl(reach, argv), args.namespace, {
    ...(args.webuiEnableWebSearch !== undefined ? { enableWebSearch: args.webuiEnableWebSearch } : {}),
    ...(args.webuiWebSearchEngine !== undefined ? { webSearchEngine: args.webuiWebSearchEngine } : {}),
    ...(args.webuiWebSearchApiKey !== undefined ? { webSearchApiKey: args.webuiWebSearchApiKey } : {}),
  });
}
