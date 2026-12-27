import { mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { CRDS, crdsEstablished, informer, untilFound, type ClusterWatch, KUBE_TOOLS } from '@koala/provision';
import { until } from '@koala/engine-core/until';
import { inject } from 'vitest';
import { installVcluster, vclusterSecret } from '../../activities/vcluster.js';
import { nodeProcesses, nodeStreams } from '../../platform/index.js';
import { startedMachine, type ServiceAccount } from '../lib/cluster-places.js';
import { ClusterAccess } from '../services/ClusterAccess.js';
import { endedBy, untilListed, untilMadeAndRolledOut, untilRolledOut, type Ending } from './rolled-out.js';
import { k3sEnding } from './k3s-ending.js';
import { testNamespaces, wipedOn, type SharedK3sOf } from './test-namespaces.js';

export interface PrivateCluster {
  namespace: string;
  address: string;
  admin: string;
  account: ServiceAccount;
  folder: string;
  kubectl(args: readonly string[]): Promise<string>;
  cluster: ClusterWatch;
  ending: Ending;
  stop(): Promise<void>;
}

export type MadePrivateCluster = Omit<PrivateCluster, 'stop' | 'kubectl' | 'cluster' | 'ending'>;

export const TEST_CHARTS = join(homedir(), '.cache', 'koala', 'charts');

const RELEASE = 'cluster';
const K3S_OWN = ['runtimeclass/nvidia', 'crd/helmcharts.helm.cattle.io', 'crd/helmchartconfigs.helm.cattle.io'];

export const slugOf = (file: string): string => basename(file).replace(/\.((integration|component|contract|dependency|container)\.)?test\.ts/, '').replace(/\.ts$/, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const ENFORCES_NETWORK_POLICIES = new Set(['loki-store']);
const SEES_REAL_NODES = new Set(['appexposureservice']);

export const CONTROL_PLANE_COPY_MIB = 450;

export const privateClusterValues = (nodeAddress: string, name: string) => ({
  controlPlane: {
    distro: { k8s: { resources: { limits: { memory: `${CONTROL_PLANE_COPY_MIB + 256}Mi` } } } },
    service: { spec: { type: 'NodePort' } },
    proxy: { extraSANs: [nodeAddress] },
    statefulSet: { persistence: { volumeClaim: { enabled: false } }, resources: { requests: { 'ephemeral-storage': `${CONTROL_PLANE_COPY_MIB + 50}Mi` } } },
  },
  rbac: { enableVolumeSnapshotRules: { enabled: false } },
  sync: {
    ...(ENFORCES_NETWORK_POLICIES.has(name) ? { toHost: { networkPolicies: { enabled: true } } } : {}),
    ...(SEES_REAL_NODES.has(name) ? { fromHost: { nodes: { enabled: true, selector: { all: true } } } } : {}),
  },
});

interface CrdListed { items?: { metadata?: { name?: string }; status?: { conditions?: { type?: string; status?: string }[] } }[] }

export const notEstablished = (listed: CrdListed): string[] =>
  (listed.items ?? []).filter((item) => !item.status?.conditions?.some((condition) => condition.type === 'Established' && condition.status === 'True')).map((item) => item.metadata?.name ?? 'a CRD with no name');

export async function controlPlaneGone(access: Pick<ClusterAccess, 'kubectl' | 'own'>, namespace: string): Promise<string | undefined> {
  const left = await access.kubectl(access.own(), ['get', 'deployment', RELEASE, '-n', namespace, '--ignore-not-found', '-o', 'name']);
  return left.trim() ? undefined : 'its control plane is gone';
}

export async function controlPlaneAnswering(host: ClusterWatch, inside: ClusterWatch, namespace: string, ending: Ending): Promise<void> {
  await untilRolledOut(host, namespace, `deployment/${RELEASE}`, ending);
  await untilListed(inside, `the private cluster in ${namespace} to answer its API`, [{ kind: 'Namespace', path: '/api/v1/namespaces' }], (listed) => (listed.items.length > 0 ? { done: true } : { waiting: 'no namespace listed yet' }), ending);
}

export const controlPlaneEnding = (host: ClusterWatch, namespace: string, shared: Ending): Ending => (listener) => {
  const deployments = informer(host, { kind: 'Deployment', path: `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/deployments` });
  return endedBy(deployments, [shared])({
    change: (listed) => { if (!listed.items.some((item) => item.metadata?.name === RELEASE)) listener.broke(`the private cluster in ${namespace}: its control plane is gone`); },
    broke: (why) => listener.broke(why),
  });
};

declare module 'vitest' {
  export interface ProvidedContext {
    privateClusters?: Record<string, MadePrivateCluster>;
  }
}

export const PRIVATE_CLUSTERS: Readonly<Record<string, readonly string[]>> = {
  'chart-crds': ['chart-crds'],
  'cluster-monitoring': ['cluster-monitoring'],
  'cluster-monitoring-secret-first': ['cluster-monitoring-secret-first', 'cluster-monitoring-secret-first-koala'],
  'cluster-steps': ['cluster-steps'],
  'loki-store': ['loki-store'],
  'egress-grants': ['egress-grants'],
  'platform-provision': ['platform-provision'],
  provisionpieceactivity: ['provisionpieceactivity'],
  appexposureservice: ['appexposureservice'],
  egressservice: ['egressservice'],
  'cluster-wide': ['cluster-wide'],
  'private-cluster': ['private-cluster'],
  'provisioning-to-root': ['provisioning-to-root'],
  'own-rules': ['own-rules'],
  'model-ready': ['model-ready'],
  'hermes-sign-in': ['hermes-sign-in'],
  'spec-volumes': ['spec-volumes'],
  'root-backend-account': ['root-backend-account'],
};

export const privateClustersOf = (files: readonly string[]): string[] => files.flatMap((file) => PRIVATE_CLUSTERS[slugOf(file)] ?? []);

export const NO_PRIVATE_CLUSTER = (name: string): string => `no private cluster ${name} was made for this run: the layer's private-clusters setup makes each one PRIVATE_CLUSTERS (infrastructure/testing/private-cluster.ts) names for its files once, before its tests, so a hook never waits on one`;

export async function privateCluster(file: string): Promise<PrivateCluster> {
  const name = slugOf(file);
  const made = inject('privateClusters')?.[name];
  if (!made) throw new Error(NO_PRIVATE_CLUSTER(name));
  const shared = inject('k3s');
  const access = accessOn(made.folder, shared.account);
  const inside = startedMachine(`private-${made.namespace}`, made.admin);
  const ending = controlPlaneEnding(access.chartCluster(access.own()), made.namespace, k3sEnding(shared.place));
  await controlPlaneAnswering(access.chartCluster(access.own()), access.chartCluster(inside), made.namespace, ending);
  const stop = async (): Promise<void> => {
    await releaseClusterWide(access, name, made.namespace);
    await wipedOn(shared, made.namespace);
  };
  return { ...made, kubectl: (args) => access.kubectl(inside, [...args]), cluster: access.chartCluster(inside), ending, stop };
}

async function releaseClusterWide(access: ClusterAccess, name: string, namespace: string): Promise<void> {
  if (!SEES_REAL_NODES.has(name)) return;
  await access.helm(access.own(), ['uninstall', RELEASE, '-n', namespace]);
}

const accessOn = (folder: string, account: ServiceAccount): ClusterAccess =>
  new ClusterAccess({ here: { koalaMachineId: 'test-run', root: false }, folder, processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS, serviceAccount: account });

async function podRangeOf(access: ClusterAccess, host: ReturnType<ClusterAccess['own']>): Promise<string> {
  const range = (await access.kubectl(host, ['get', 'nodes', '-o', 'jsonpath={.items[0].spec.podCIDR}'])).trim();
  if (!range) throw new Error('the run\'s k3s names no pod range for its node, so its private clusters cannot be given the one their pods have');
  return range;
}

export async function makePrivateCluster(name: string, shared: SharedK3sOf & { account: ServiceAccount }): Promise<PrivateCluster> {
  const folder = mkdtempSync(join(tmpdir(), 'koala-private-cluster-'));
  const access = accessOn(folder, shared.account);
  const host = access.own();
  const namespaces = testNamespaces(shared);
  const namespace = namespaces.name(`vc-${name}`);
  try {
    await access.kubectl(host, ['create', 'namespace', namespace]);
    const nodeAddress = (await access.kubectl(host, ['get', 'nodes', '-o', 'jsonpath={.items[0].status.addresses[?(@.type=="InternalIP")].address}'])).trim();
    await installVcluster(access, host, TEST_CHARTS, { name: RELEASE, namespace, values: privateClusterValues(nodeAddress, name) }, (ms) => new Promise((done) => { setTimeout(done, ms); }));
    const nodePort = (await access.kubectl(host, ['get', 'service', RELEASE, '-n', namespace, '-o', 'jsonpath={.spec.ports[?(@.name=="https")].nodePort}'])).trim();
    const signIn = Buffer.from(await access.kubectl(host, ['get', 'secret', vclusterSecret(RELEASE), '-n', namespace, '-o', 'jsonpath={.data.config}']), 'base64').toString('utf8');
    const admin = signIn.replace(/server: \S+/, `server: https://${nodeAddress}:${nodePort}`);
    writeFileSync(join(folder, 'admin.yaml'), admin, { mode: 0o600 });
    const inside = startedMachine(`private-${namespace}`, admin);
    await untilFound(`the vcluster in ${namespace} to answer at ${nodeAddress}:${nodePort}`, async () => { await access.kubectl(inside, ['get', '--raw', '/readyz']); return true; }, () => controlPlaneGone(access, namespace));
    const ending = controlPlaneEnding(access.chartCluster(host), namespace, k3sEnding(shared.place));
    const cluster = access.chartCluster(inside);
    await until(`the private cluster in ${namespace} to make its default account`, endedBy(informer(cluster, { kind: 'ServiceAccount', path: '/api/v1/namespaces/default/serviceaccounts' }), [ending]),
      (listed) => (listed.items.some((item) => item.metadata?.name === 'default') ? { done: true } : { waiting: 'no default service account yet' }));
    await untilMadeAndRolledOut(cluster, 'kube-system', 'deployment/coredns', ending);
    const range = await podRangeOf(access, host);
    for (const node of (await access.kubectl(inside, ['get', 'nodes', '-o', 'name'])).split('\n').filter(Boolean)) {
      if (!SEES_REAL_NODES.has(name)) await access.kubectl(inside, ['patch', node, '--type=merge', '-p', JSON.stringify({ spec: { podCIDR: range, podCIDRs: [range] } })]);
    }
    const k3sOwn = JSON.parse(await access.kubectl(host, ['get', ...K3S_OWN, '-o', 'json'])) as { items: { apiVersion: string; kind: string; metadata: { name: string; labels?: Record<string, string> }; status?: unknown }[] };
    await access.apply(inside, k3sOwn.items.map(({ apiVersion, kind, metadata, status: _status, ...rest }) => JSON.stringify({ apiVersion, kind, metadata: { name: metadata.name, labels: metadata.labels ?? {} }, ...rest })).join('\n---\n'));
    const crds = K3S_OWN.filter((name) => name.startsWith('crd/'));
    await untilListed(cluster, `the private cluster in ${namespace} to establish ${crds.join(', ')}`, [CRDS], crdsEstablished(crds.map((crd) => crd.slice('crd/'.length))), ending);
    await access.kubectl(inside, ['create', 'serviceaccount', 'koala', '-n', 'default']);
    await access.kubectl(inside, ['create', 'clusterrolebinding', 'koala', '--clusterrole=cluster-admin', '--serviceaccount=default:koala']);
    const token = (await access.kubectl(inside, ['create', 'token', 'koala', '-n', 'default', '--duration=1h'])).trim();
    const account: ServiceAccount = { host: nodeAddress, port: nodePort, caFile: join(folder, 'ca.crt'), tokenFile: join(folder, 'token') };
    writeFileSync(account.caFile, Buffer.from(/certificate-authority-data: (\S+)/.exec(admin)![1]!, 'base64').toString('utf8'), { mode: 0o600 });
    writeFileSync(account.tokenFile, token, { mode: 0o600 });
    return { namespace, address: nodeAddress, admin, account, folder, kubectl: (args) => access.kubectl(inside, [...args]), cluster, ending, stop: () => namespaces.removeAll() };
  } catch (failure) {
    await namespaces.removeAll();
    throw failure;
  }
}
