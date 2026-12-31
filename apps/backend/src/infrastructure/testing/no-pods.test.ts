import { describe, expect, it } from 'vitest';
import { ClusterCommandFailed, KUBE_TOOLS } from '@koala/provision';
import { podsRefused, type Kubectl } from './no-pods.js';

const REFUSED = 'Error from server (Forbidden): error when creating "STDIN": pods "probe" is forbidden: exceeded quota: none, requested: pods=1, used: pods=0, limited: pods=0';
const NOT_COUNTED = 'Error from server (Forbidden): error when creating "STDIN": pods "probe" is forbidden: status unknown for quota: none, resources: pods';
const NO_ACCOUNT_YET = 'Error from server (Forbidden): error when creating "STDIN": pods "probe" is forbidden: error looking up service account quota-shop/default: serviceaccount "default" not found';
const UNREACHED = 'Unable to connect to the server: dial tcp 127.0.0.1:6443: connect: connection refused';
const atOnce = { after: async () => undefined };

type Answer = { admitted: true } | { refused: string };

function cluster(probes: readonly Answer[], quota: 'kept' | 'removed' = 'kept') {
  const asked: { args: readonly string[]; input?: string | undefined }[] = [];
  let probe = 0;
  const kubectl: Kubectl = async (args, input) => {
    asked.push({ args, input });
    if (args[0] === 'get') return quota === 'kept' ? 'resourcequota/none\n' : '';
    if (!args.includes('--dry-run=server')) return '';
    const answer = probes[probe];
    probe += 1;
    if (!answer) throw new Error('the cluster was asked for more pods than this test scripted');
    if ('refused' in answer) throw new ClusterCommandFailed('machine-desk', { command: KUBE_TOOLS.kubectl, args: [...args] }, { code: 1, stdout: '', stderr: answer.refused });
    return 'pod/probe created (server dry run)\n';
  };
  return { kubectl, asked, probes: () => asked.filter((one) => one.args.includes('--dry-run=server')) };
}

describe('a test namespace whose cluster refuses to make its pods', () => {
  it('is given a quota of no pods, and is ready only once the cluster refuses a pod there for it', async () => {
    const shop = cluster([{ refused: NO_ACCOUNT_YET }, { admitted: true }, { refused: NOT_COUNTED }, { refused: UNREACHED }, { admitted: true }, { refused: REFUSED }]);

    await podsRefused(shop.kubectl, 'quota-shop', atOnce);

    expect(shop.asked[0]?.args).toEqual(['create', 'quota', 'none', '-n', 'quota-shop', '--hard=pods=0']);
    expect(shop.probes()).toHaveLength(6);
    const asked = JSON.parse(shop.probes()[0]?.input ?? '{}') as { kind?: string; metadata?: { namespace?: string } };
    expect(asked.kind).toBe('Pod');
    expect(asked.metadata?.namespace).toBe('quota-shop');
  });

  it('makes no pod of its own while it asks', async () => {
    const shop = cluster([{ admitted: true }, { refused: REFUSED }]);

    await podsRefused(shop.kubectl, 'quota-shop', atOnce);

    expect(shop.asked.filter((one) => one.args[0] === 'create' && one.args[1] !== 'quota').every((one) => one.args.includes('--dry-run=server'))).toBe(true);
  });

  it('fails with what the cluster said when it refuses the pod for another reason, which no wait changes', async () => {
    const shop = cluster([{ refused: 'Error from server (Forbidden): pods is forbidden: User "ann" cannot create resource "pods" in the namespace "quota-shop"' }]);

    await expect(podsRefused(shop.kubectl, 'quota-shop', atOnce)).rejects.toThrow(/quota-shop to refuse its pods: the cluster refused a pod there for another reason: .*User "ann" cannot create resource "pods"/);
  });

  it('fails saying its quota is gone when the quota was removed while a pod was still admitted', async () => {
    const shop = cluster([{ admitted: true }], 'removed');

    await expect(podsRefused(shop.kubectl, 'quota-shop', atOnce)).rejects.toThrow('quota-shop to refuse its pods: quota/none is no longer in quota-shop');
  });
});
