import type { SignInBundle } from '../infrastructure/index.js';
import type { AppSignIn } from '../instances/index.js';
import type { Reach } from '../infrastructure/index.js';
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
  signIn: AppSignInService | undefined,
): Promise<EnsureAppSignInResult> {
  if (!args.deploymentRecordId || !signIn) return {};
  const ensured = await signIn.ensure(args.deploymentRecordId);
  return ensured ? { bundle: ensured.bundle } : {};
}

export async function ApplyAppSignInActivity(
  args: ApplyAppSignInArgs,
  steps: Pick<ClusterSteps, 'access'>,
  signIn: AppSignInService | undefined,
): Promise<void> {
  if (!args.bundle || args.bundle.afterReady.length === 0 || !signIn) return;
  const reach = handedReach(args);
  try {
    await signIn.applyAfterReady(args.bundle, async (container, script) => {
      const raw = await steps.access.kubectl(reach, ['get', 'pods', '-n', args.namespace, '-o', 'json']);
      const pod = runningPodForContainer(raw, container);
      if (!pod) throw new Error(`no running pod with container "${container}" found in namespace "${args.namespace}"`);
      await steps.access.kubectl(reach, ['exec', '-i', '-n', args.namespace, pod, '-c', container, '--', 'sh', '-s'], script);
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
  signIn: AppSignInService | undefined,
): Promise<void> {
  if (!args.deploymentRecordId || !signIn) return;
  await signIn.revoke(args.deploymentRecordId);
}
