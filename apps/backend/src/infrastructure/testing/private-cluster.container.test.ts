import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import { runStamp } from '@koala/environments';
import { nodeProcesses, nodeStreams } from '../../platform/index.js';
import { ClusterAccess, clusterAccessOfKubeconfig } from '../services/ClusterAccess.js';
import { clusterWide, namespacesOf } from './cluster-wide.js';
import { controlPlaneAnswering, controlPlaneEnding, controlPlaneGone, makePrivateCluster, privateCluster } from './private-cluster.js';
import { k3sEnding } from './k3s-ending.js';
import { untilRolledOut } from './rolled-out.js';
import { KUBE_TOOLS } from '@koala/provision';

const shared = join(mkdtempSync(join(tmpdir(), 'koala-private-cluster-')), 'shared.yaml');
writeFileSync(shared, inject('k3s').admin, { mode: 0o600 });
const onShared = (...args: string[]) => {
  const { access, target } = clusterAccessOfKubeconfig(inject('k3s').admin, 'shared-k3s');
  return access.kubectl(target, args);
};

describe('a cluster of a test file\'s own', () => {
  it('is waited on, by its control plane\'s rollout, while the control plane restarts, so a file that starts then reaches an API that answers', async () => {
    const made = await makePrivateCluster('answering', inject('k3s'));
    try {
      const { access, target } = clusterAccessOfKubeconfig(inject('k3s').admin, 'shared-k3s');
      await access.kubectl(target, ['scale', 'deployment/cluster', '-n', made.namespace, '--replicas=0']);
      await access.kubectl(target, ['wait', '--for=delete', 'pod', '-l', 'app=vcluster', '-n', made.namespace]);
      await access.kubectl(target, ['scale', 'deployment/cluster', '-n', made.namespace, '--replicas=1']);

      const { access: inside, target: own } = clusterAccessOfKubeconfig(made.admin, 'private');
      await controlPlaneAnswering(access.chartCluster(target), inside.chartCluster(own), made.namespace, controlPlaneEnding(access.chartCluster(target), made.namespace, k3sEnding(inject('k3s').place)));

      expect(await inside.kubectl(own, ['get', '--raw', '/readyz'])).toBe('ok');
    } finally {
      await made.stop();
    }
  });

  it('gives a file a cluster of its own inside the run\'s k3s that no other file sees, with the runtime and Helm kinds and the pod range a machine\'s k3s has, and takes it away after', async () => {
    const before = await clusterWide(shared);
    const cluster = await privateCluster(import.meta.filename);
    const access = new ClusterAccess({ here: { koalaMachineId: 'desk', root: false }, folder: mkdtempSync(join(tmpdir(), 'koala-private-cluster-access-')), processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS, serviceAccount: cluster.account });
    const own = access.own();

    expect(cluster.namespace).toMatch(new RegExp(`^${runStamp(process.env)}-[0-9a-f]{10}[0-9a-z]+-vc-private-cluster$`));
    expect(await namespacesOf(shared)).toContain(cluster.namespace);
    const sharedAccess = new ClusterAccess({ here: { koalaMachineId: 'desk', root: false }, folder: mkdtempSync(join(tmpdir(), 'koala-private-cluster-shared-')), processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS, serviceAccount: inject('k3s').account });
    expect(await controlPlaneGone(sharedAccess, cluster.namespace)).toBeUndefined();

    await access.apply(own, JSON.stringify({ apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'ClusterRole', metadata: { name: 'only-in-here' }, rules: [] }));
    await access.apply(own, JSON.stringify({
      apiVersion: 'apiextensions.k8s.io/v1', kind: 'CustomResourceDefinition', metadata: { name: 'gadgets.private.test' },
      spec: { group: 'private.test', scope: 'Namespaced', names: { plural: 'gadgets', kind: 'Gadget' }, versions: [{ name: 'v1', served: true, storage: true, schema: { openAPIV3Schema: { type: 'object' } } }] },
    }));
    await access.kubectl(own, ['create', 'namespace', 'shop']);
    await access.kubectl(own, ['run', 'web', '-n', 'shop', '--image=busybox:1.37', '--restart=Never', '--', 'sh', '-c', 'nslookup kubernetes.default.svc.cluster.local && sleep 3600']);
    await untilRolledOut(access.chartCluster(own), 'shop', 'pod/web', cluster.ending);

    expect(await access.kubectl(own, ['get', 'clusterrole', 'only-in-here', '-o', 'name'])).toBe('clusterrole.rbac.authorization.k8s.io/only-in-here\n');
    expect(await access.kubectl(own, ['get', 'runtimeclass', 'nvidia', '-o', 'jsonpath={.handler}'])).toBe('nvidia');
    expect(await access.kubectl(own, ['get', 'helmchartconfigs', '-n', 'kube-system', '-o', 'name'])).toBe('');
    expect(await access.kubectl(own, ['get', 'nodes', '-o', 'jsonpath={.items[*].spec.podCIDR}'])).toBe(await onShared('get', 'nodes', '-o', 'jsonpath={.items[0].spec.podCIDR}'));
    expect((await clusterWide(shared)).filter((entry) => !before.includes(entry))).toEqual([]);
    expect(await namespacesOf(shared)).not.toContain('shop');
    expect(await onShared('get', 'pods', '-n', cluster.namespace, '-l', 'vcluster.loft.sh/namespace=shop', '-o', 'name')).not.toBe('');

    await cluster.stop();

    expect(await namespacesOf(shared)).not.toContain(cluster.namespace);
    expect(await controlPlaneGone(sharedAccess, cluster.namespace)).toBe('its control plane is gone');
  });
});
