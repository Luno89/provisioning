import { describe, expect, it } from 'vitest';
import type { Source } from '@koala/engine-core/until';
import { scriptedRollout, type Snapshot } from '@koala/provision/testing';
import { endedBy, knocked, untilMadeAndRolledOut, untilRolledOut, type Ending } from './rolled-out.js';

const pod = (ready: boolean, options: { waiting?: string; phase?: string } = {}) => ({
  kind: 'Pod', metadata: { name: 'web', namespace: 'shop' },
  status: { phase: options.phase ?? 'Running', containerStatuses: [{ name: 'web', ready, restartCount: 0, state: options.waiting ? { waiting: { reason: options.waiting, message: `${options.waiting} for busybox` } } : { running: {} } }] },
});

const coredns = (available: number) => [
  { kind: 'Deployment', metadata: { name: 'coredns', generation: 1, annotations: { 'deployment.kubernetes.io/revision': '1' } }, spec: { replicas: 1 }, status: { observedGeneration: 1, replicas: 1, updatedReplicas: 1, availableReplicas: available, readyReplicas: available } },
  { kind: 'ReplicaSet', metadata: { name: 'coredns-1', annotations: { 'deployment.kubernetes.io/revision': '1' }, ownerReferences: [{ kind: 'Deployment', name: 'coredns' }] } },
  { kind: 'Pod', metadata: { name: 'coredns-1-a', ownerReferences: [{ kind: 'ReplicaSet', name: 'coredns-1' }] }, status: { phase: 'Running', containerStatuses: [{ name: 'coredns', ready: available > 0, restartCount: 0, state: { running: {} } }] } },
];

const snapshots = (...items: unknown[][]): Snapshot[] => items.map((one) => ({ items: one }));
const never: Ending = () => ({ close: () => undefined });
const endsSaying = (why: string): Ending => (listener) => {
  queueMicrotask(() => listener.broke(why));
  return { close: () => undefined };
};

describe('waiting in a test until a workload on a cluster is ready, on the cluster\'s own watch', () => {
  it('ends once a pod is ready, waiting while it is not', async () => {
    const cluster = scriptedRollout([snapshots([pod(false)], [pod(false)], [pod(true)])]);
    await untilRolledOut(cluster, 'shop', 'pod/web', never);
    expect(cluster.listed.length).toBeGreaterThan(0);
  });

  it('fails at once with why when the pod can never become ready', async () => {
    await expect(untilRolledOut(scriptedRollout([snapshots([pod(false, { waiting: 'ErrImagePull' })])]), 'shop', 'pod/web', never)).rejects.toThrow(/pod\/web cannot become ready: .*ErrImagePull/);
  });

  it('fails at once with why when the pod has ended, which a pod waited on to be ready never comes back from', async () => {
    await expect(untilRolledOut(scriptedRollout([snapshots([pod(false, { phase: 'Failed' })])]), 'shop', 'pod/web', never)).rejects.toThrow('pod/web in shop to be ready: pod/web has ended Failed');
  });

  it('fails at once, naming it, when the workload is not there, since what applies it returned before the wait began', async () => {
    await expect(untilRolledOut(scriptedRollout([snapshots([])]), 'shop', 'deployment/shop', never)).rejects.toThrow('deployment/shop in shop to be ready: deployment/shop is not in shop, and what applies it has returned, so it never will be');
  });

  it('waits for a workload a controller makes until it is made, then until it is ready', async () => {
    const said: string[] = [];
    await untilMadeAndRolledOut(scriptedRollout([snapshots([], coredns(0), coredns(1))]), 'kube-system', 'deployment/coredns', never, (waiting) => said.push(waiting));
    expect(said[0]).toBe('deployment/coredns is not made yet');
    expect(said.length).toBeGreaterThan(1);
  });

  it('fails with why once the cluster it waits on has ended', async () => {
    await expect(untilRolledOut(scriptedRollout([snapshots([pod(false)])]), 'shop', 'pod/web', endsSaying('k3s\'s container exited with 1'))).rejects.toThrow('pod/web in shop to be ready: k3s\'s container exited with 1');
  });
});

describe('a source ended by what it runs on', () => {
  it('passes on what its source says, and breaks with the ending\'s why, closing both', async () => {
    const closed: string[] = [];
    let say: ((state: number) => void) | undefined;
    let end: ((why: string) => void) | undefined;
    const source: Source<number> = (listener) => { say = (state) => listener.change(state); return { close: () => closed.push('source') }; };
    const ending: Ending = (listener) => { end = (why) => listener.broke(why); return { close: () => closed.push('ending') }; };
    const heard: unknown[] = [];
    endedBy(source, [ending])({ change: (state) => heard.push(state), broke: (why) => heard.push(`broke: ${why}`) });
    say!(1);
    end!('gone');
    expect(heard).toEqual([1, 'broke: gone']);
    expect(closed.sort()).toEqual(['ending', 'source']);
  });
});

describe('a pod run to knock on something, waited on until it finishes', () => {
  const knock = (phase: string, reason?: string) => ({ items: [{ kind: 'Pod', metadata: { name: 'own' }, status: { phase, ...(reason ? { reason } : {}) } }] });

  it('fails at once naming the pod, its reason and what it printed once it failed, which a pod that never restarts never comes back from', async () => {
    expect(await knocked('own', 'stores', async () => 'wget: bad address\n')(knock('Failed', 'Error'))).toEqual({ hopeless: 'pod/own failed (Error): wget: bad address' });
  });

  it('ends once it succeeded, waits while it runs, and fails at once when it is not there', async () => {
    expect(await knocked('own', 'stores', async () => '')(knock('Succeeded'))).toEqual({ done: true });
    expect(await knocked('own', 'stores', async () => '')(knock('Running'))).toEqual({ waiting: 'it is Running' });
    expect(await knocked('own', 'stores', async () => '')({ items: [] })).toEqual({ hopeless: 'pod/own is not in stores, and it was created before the wait began' });
  });
});
