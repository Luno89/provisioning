import type { AppApi, Reach, ServiceHttp, SignInBundle, Target } from '../infrastructure/index.js';
import { carriesSignIn, needsNothingInThePod } from '../infrastructure/index.js';
import type { AppSignIn } from '../instances/index.js';
import { listAt, textAt } from '../platform/index.js';
import type { ClusterSteps } from './cluster-steps.js';
import { handedReach } from './handed-reach.js';

export interface EnsureAppSignInArgs {
  deploymentRecordId?: string | undefined;
}

export interface EnsureAppSignInResult {
  bundle?: SignInBundle | undefined;
}

export interface ApplyAppSignInArgs {
  deploymentRecordId?: string | undefined;
  namespace: string;
  clusterId: string;
  reach?: Reach | undefined;
  kubeconfig?: string | undefined;
  bundle?: SignInBundle | undefined;
  notUp?: string | undefined;
}

export interface RevokeAppClientsArgs {
  deploymentRecordId?: string | undefined;
}

export type AppSignInService = Pick<AppSignIn, 'ensure' | 'applyAfterReady' | 'recordApplied' | 'revoke'>;

function runningPodForContainer(rawJson: string, container: string): string | undefined {
  const pods = listAt(JSON.parse(rawJson || '{}') as unknown, 'items');
  const matching = pods.filter((pod) => {
    const phase = textAt(pod, 'status', 'phase');
    if (phase !== 'Running') return false;
    return listAt(pod, 'spec', 'containers').some((entry) => textAt(entry, 'name') === container);
  });
  const ready = matching.find((pod) =>
    listAt(pod, 'status', 'conditions').some((cond) => textAt(cond, 'type') === 'Ready' && textAt(cond, 'status') === 'True'),
  );
  return textAt(ready ?? matching[0], 'metadata', 'name');
}

export async function EnsureAppSignInActivity(
  args: EnsureAppSignInArgs,
  signIn: AppSignInService,
): Promise<EnsureAppSignInResult> {
  if (!args.deploymentRecordId) return {};
  const ensured = await signIn.ensure(args.deploymentRecordId);
  if (!ensured) return {};
  if ('waiting' in ensured) {
    await signIn.recordApplied(args.deploymentRecordId, { status: 'waiting', why: ensured.waiting });
    return {};
  }
  return { bundle: ensured.bundle };
}

export interface AppCarriesSignInArgs {
  namespace: string;
  clusterId: string;
  reach?: Reach | undefined;
  bundle: SignInBundle;
}

export async function AppCarriesSignInActivity(args: AppCarriesSignInArgs, { access }: Pick<ClusterSteps, 'access'>): Promise<boolean> {
  if (needsNothingInThePod(args.bundle)) return true;
  const reach = handedReach(args);
  const secret = await access.kubectl(reach, ['get', 'secret', args.bundle.secretName, '-n', args.namespace, '--ignore-not-found', '-o', 'json']);
  return carriesSignIn(args.bundle, secret, await access.kubectl(reach, ['get', 'deployments', '-n', args.namespace, '-o', 'json']));
}

export type AppHttpAt = (cluster: Target, namespace: string, api: AppApi) => Promise<ServiceHttp>;

export async function ApplyAppSignInActivity(
  args: ApplyAppSignInArgs,
  steps: Pick<ClusterSteps, 'access'> & { appHttp: AppHttpAt },
  signIn: AppSignInService,
): Promise<void> {
  if (!args.bundle || args.bundle.afterReady.length === 0) return;
  if (args.notUp !== undefined) {
    if (args.deploymentRecordId) await signIn.recordApplied(args.deploymentRecordId, { status: 'failed', error: `the app did not come up, so sign-in was not set up in it: ${args.notUp}` });
    return;
  }
  const reach = handedReach(args);
  if (args.deploymentRecordId) await signIn.recordApplied(args.deploymentRecordId, { status: 'running' });
  try {
    await signIn.applyAfterReady(args.deploymentRecordId, args.bundle, {
      exec: async (container, command) => {
        const raw = await steps.access.kubectl(reach, ['get', 'pods', '-n', args.namespace, '-o', 'json']);
        const pod = runningPodForContainer(raw, container);
        if (!pod) throw new Error(`no running pod with container "${container}" found in namespace "${args.namespace}"`);
        await steps.access.kubectl(reach, ['exec', '-n', args.namespace, pod, '-c', container, '--', ...command]);
      },
      at: (api) => steps.appHttp(reach, args.namespace, api),
    });
    if (args.deploymentRecordId) await signIn.recordApplied(args.deploymentRecordId, { status: 'applied' });
  } catch (err) {
    if (args.deploymentRecordId) {
      await signIn.recordApplied(args.deploymentRecordId, { status: 'failed', error: (err as Error).message });
    }
    throw err;
  }
}

export async function RevokeAppClientsActivity(
  args: RevokeAppClientsArgs,
  signIn: AppSignInService,
): Promise<void> {
  if (!args.deploymentRecordId) return;
  await signIn.revoke(args.deploymentRecordId);
}
