import { describe, expect, it } from 'vitest';
import { goingOf, type OnCluster } from './namespaces-going.js';

const mine = (name: string): boolean => name.startsWith('k0000aaaa');
const REMOVED = '2026-12-31T00:00:00Z';

const namespace = (name: string, more: { asked?: boolean; remaining?: string; finalizers?: string[] } = {}): unknown => ({
  metadata: { name, ...(more.asked === false ? {} : { deletionTimestamp: REMOVED }), ...(more.finalizers ? { finalizers: more.finalizers } : {}) },
  status: {
    phase: more.asked === false ? 'Active' : 'Terminating',
    conditions: [
      { type: 'NamespaceDeletionContentFailure', status: 'False', message: 'All content successfully deleted, may be waiting on finalization' },
      { type: 'NamespaceFinalizersRemaining', status: more.remaining ? 'True' : 'False', message: more.remaining ? `Some content in the namespace has finalizers remaining: ${more.remaining}` : 'All content-preserving finalizers finished' },
    ],
  },
});
const volume = (name: string, claimedIn: string, policy: 'Delete' | 'Retain', asked = false): unknown => ({
  metadata: { name, ...(asked ? { deletionTimestamp: REMOVED } : {}) }, spec: { claimRef: { namespace: claimedIn }, persistentVolumeReclaimPolicy: policy },
});
const pod = (name: string, inside: string): unknown => ({ metadata: { name, namespace: inside } });
const cluster = (more: Partial<OnCluster>): OnCluster => ({ namespaces: [], volumes: [], pods: [], ...more });

describe('what is left of the namespaces test files asked k3s to remove', () => {
  it('is nothing once every one of them is gone, whatever else is on the cluster', () => {
    expect(goingOf(cluster({ namespaces: [namespace('kube-system', { asked: false }), namespace('k1111bbbb-other')], volumes: [volume('pv-other', 'k1111bbbb-other', 'Delete')] }), mine)).toEqual({ going: [], never: undefined });
  });

  it('is each still being removed, with what Kubernetes says holds it, and each volume its claims still hold', () => {
    const { going, never } = goingOf(cluster({
      namespaces: [namespace('k0000aaaa-shop'), namespace('k0000aaaa-store', { remaining: 'kubernetes.io/pvc-protection in 1 resource instances' })],
      volumes: [volume('pv-shop', 'k0000aaaa-shop', 'Delete'), volume('pv-asked', 'k0000aaaa-gone', 'Retain', true)],
    }), mine);
    expect(going).toEqual([
      'k0000aaaa-shop',
      'k0000aaaa-store (it is being removed, and Kubernetes is waiting on: Some content in the namespace has finalizers remaining: kubernetes.io/pvc-protection in 1 resource instances)',
      'persistentvolume/pv-shop',
      'persistentvolume/pv-asked',
    ]);
    expect(never).toBeUndefined();
  });

  it('is not one nobody asked to remove, nor a volume that is kept, since no wait would end it: the layer names those as left behind', () => {
    expect(goingOf(cluster({
      namespaces: [namespace('k0000aaaa-forgotten', { asked: false })],
      volumes: [volume('pv-forgotten', 'k0000aaaa-forgotten', 'Delete'), volume('pv-kept', 'k0000aaaa-gone', 'Retain')],
    }), mine)).toEqual({ going: [], never: undefined });
  });

  it('can never go once no pod is left that could clear a finalizer Kubernetes does not clear itself, and says which holds which', () => {
    const held = namespace('k0000aaaa-held', { remaining: 'koala.test/hold in 1 resource instances, kubernetes.io/pvc-protection in 2 resource instances' });
    const own = namespace('k0000aaaa-own', { finalizers: ['example.com/keep'] });
    const never = 'k0000aaaa-held is held by koala.test/hold, k0000aaaa-own is held by example.com/keep, and no pod of the test files is left that could let go';
    expect(goingOf(cluster({ namespaces: [held, own] }), mine).never).toBe(never);
    expect(goingOf(cluster({ namespaces: [held, own], pods: [pod('app', 'k1111bbbb-other')] }), mine).never).toBe(never);
    expect(goingOf(cluster({ namespaces: [held, own], pods: [pod('controller', 'k0000aaaa-own')] }), mine).never).toBeUndefined();
  });

  it('may still go while only finalizers Kubernetes or k3s clears are left', () => {
    const remaining = ['kubernetes.io/pvc-protection', 'foregroundDeletion', 'orphan', 'batch.kubernetes.io/job-tracking', 'wrangler.cattle.io/on-helm-chart-remove'].map((name) => `${name} in 1 resource instances`).join(', ');
    expect(goingOf(cluster({ namespaces: [namespace('k0000aaaa-busy', { remaining })] }), mine).never).toBeUndefined();
  });
});
