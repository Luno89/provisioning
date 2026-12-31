import { failureOf } from '@koala/engine-core/failures';
import { untilFound, waiting, type Pace } from '@koala/engine-core/probed';
import { Hopeless } from '@koala/engine-core/until';

export type Kubectl = (args: readonly string[], input?: string) => Promise<string>;

const QUOTA = 'none';
const REFUSED_FOR_THE_QUOTA = 'exceeded quota';
const REFUSED_ONLY_FOR_NOW = ['status unknown for quota', 'error looking up service account'];

const saidBy = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export async function podsRefused(kubectl: Kubectl, namespace: string, pace?: Pace): Promise<void> {
  await kubectl(['create', 'quota', QUOTA, '-n', namespace, '--hard=pods=0']);
  const pod = JSON.stringify({ apiVersion: 'v1', kind: 'Pod', metadata: { name: 'probe', namespace }, spec: { containers: [{ name: 'probe', image: 'registry.k8s.io/pause:3.9' }] } });
  await untilFound(`${namespace} to refuse its pods`, async () => {
    try {
      await kubectl(['create', '--dry-run=server', '-f', '-', '-o', 'name'], pod);
    } catch (err) {
      const said = saidBy(err);
      if (said.includes(REFUSED_FOR_THE_QUOTA)) return true;
      if (failureOf(err).kind === 'final' && !REFUSED_ONLY_FOR_NOW.some((one) => said.includes(one))) throw new Hopeless(`${namespace} to refuse its pods: the cluster refused a pod there for another reason: ${said}`);
      return waiting(said);
    }
    return waiting(`the cluster still admits a pod in ${namespace}, its quota not counted yet`);
  }, async () => ((await kubectl(['get', 'quota', QUOTA, '-n', namespace, '--ignore-not-found', '-o', 'name'])).trim() ? undefined : `quota/${QUOTA} is no longer in ${namespace}`), { pace });
}
