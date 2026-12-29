import { proxyActivities } from '@temporalio/workflow';
import type { AppCarriesSignInArgs, ApplyAppSignInArgs, EnsureAppSignInArgs, EnsureAppSignInResult } from '../activities/AppSignInActivities.js';
import type { Reach, SignInBundle } from '../infrastructure/index.js';
import { LIVE_ACTIVITY } from '../platform/lib/activity-liveness.js';
import { ACTIVITY_RETRY } from '../platform/lib/activity-retry.js';
import { awaitWorkload } from './await-workload.js';

const { EnsureAppSignInActivity, AppCarriesSignInActivity, ApplyAppSignInActivity } = proxyActivities<{
  AppCarriesSignInActivity: (args: AppCarriesSignInArgs) => Promise<boolean>;
  EnsureAppSignInActivity: (args: EnsureAppSignInArgs) => Promise<EnsureAppSignInResult>;
  ApplyAppSignInActivity: (args: ApplyAppSignInArgs) => Promise<void>;
}>({ retry: ACTIVITY_RETRY, ...LIVE_ACTIVITY });

export interface WorkloadSignInArgs {
  deploymentRecordId?: string | undefined;
  appType?: string | undefined;
  name: string;
  namespace?: string | undefined;
  clusterId: string;
  reach?: Reach | undefined;
  kubeconfig?: string | undefined;
  logFile?: string | undefined;
  radianceApiKey?: string | undefined;
}

export async function runWorkloadWithSignIn<A extends WorkloadSignInArgs, R extends object>(
  enabled: boolean,
  args: A,
  prepare: () => Promise<boolean>,
  run: (next: A & { modelPreDownloaded: boolean; signInBundle?: SignInBundle }) => Promise<R>,
  { signInOnly = false }: { signInOnly?: boolean | undefined } = {},
) {
  const namespace = args.namespace ?? args.name.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  const signInBundle = enabled && args.deploymentRecordId
    ? (await EnsureAppSignInActivity({ deploymentRecordId: args.deploymentRecordId })).bundle
    : undefined;
  const carried = signInOnly && (!signInBundle || await AppCarriesSignInActivity({ namespace, clusterId: args.clusterId, reach: args.reach, bundle: signInBundle }));
  const result = carried ? undefined : await run({
    ...args,
    modelPreDownloaded: await prepare(),
    ...(signInBundle ? { signInBundle } : {}),
  });
  const verdict = await awaitWorkload({ name: args.name, namespace: args.namespace, clusterId: args.clusterId, reach: args.reach, logFile: args.logFile, appType: args.appType, deploymentRecordId: args.deploymentRecordId, ...(args.radianceApiKey ? { radianceApiKey: args.radianceApiKey } : {}) });
  if (enabled && signInBundle && signInBundle.afterReady.length > 0) {
    await ApplyAppSignInActivity({
      deploymentRecordId: args.deploymentRecordId,
      namespace,
      clusterId: args.clusterId,
      reach: args.reach,
      kubeconfig: args.kubeconfig,
      bundle: signInBundle,
      ...(verdict.workload === 'healthy' ? {} : { notUp: verdict.workloadReason }),
    });
  }
  return { ...result, ...verdict };
}
