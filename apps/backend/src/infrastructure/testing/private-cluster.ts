import { mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { waitUntil, waiting } from '@koala/provision';
import { inject } from 'vitest';
import { installVcluster, vclusterSecret } from '../../activities/vcluster.js';
import { nodeProcesses, nodeStreams } from '../../platform/index.js';
import { startedMachine, type ServiceAccount } from '../lib/cluster-places.js';
import { CLUSTER_TOOL_PATHS, ClusterAccess } from '../services/ClusterAccess.js';
import { untilRolledOut } from './rolled-out.js';
import { NAMESPACE_MARK_LENGTH, testNamespaces, wipedOn, type SharedK3sOf } from './test-namespaces.js';

export interface PrivateCluster {
  namespace: string;
  address: string;
  admin: string;
  account: ServiceAccount;
  folder: string;
  kubectl(args: readonly string[]): Promise<string>;
  gone(): Promise<string | undefined>;
  stop(): Promise<void>;
}

export type MadePrivateCluster = Omit<PrivateCluster, 'stop' | 'kubectl' | 'gone'>;

export const TEST_CHARTS = join(homedir(), '.cache', 'koala', 'charts');

const RELEASE = 'cluster';
const K3S_OWN = ['runtimeclass/nvidia', 'crd/helmcharts.helm.cattle.io', 'crd/helmchartconfigs.helm.cattle.io'];
const NAMESPACE_ROOM = 63 - NAMESPACE_MARK_LENGTH - 'vc-'.length;

export const slugOf = (file: string): string => basename(file).replace(/\.((integration|component|contract|dependency|container)\.)?test\.ts/, '').replace(/\.ts$/, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').slice(0, NAMESPACE_ROOM).replace(/^-+|-+$/g, '');

const valuesOn = (nodeAddress: string): Record<string, unknown> => ({
  controlPlane: {
    service: { spec: { type: 'NodePort' } },
    proxy: { extraSANs: [nodeAddress] },
    statefulSet: { persistence: { volumeClaim: { enabled: false } } },
  },
  rbac: { enableVolumeSnapshotRules: { enabled: false } },
});

interface CrdListed { items?: { metadata?: { name?: string }; status?: { conditions?: { type?: string; status?: string }[] } }[] }

export const notEstablished = (listed: CrdListed): string[] =>
  (listed.items ?? []).filter((item) => !item.status?.conditions?.some((condition) => condition.type === 'Established' && condition.status === 'True')).map((item) => item.metadata?.name ?? 'a CRD with no name');

export async function controlPlaneGone(access: Pick<ClusterAccess, 'kubectl' | 'own'>, namespace: string): Promise<string | undefined> {
  const left = await access.kubectl(access.own(), ['get', 'deployment', RELEASE, '-n', namespace, '--ignore-not-found', '-o', 'name']);
  return left.trim() ? undefined : 'its control plane is gone';
}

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
  return { ...made, kubectl: (args) => access.kubectl(inside, [...args]), gone: () => controlPlaneGone(access, made.namespace), stop: () => wipedOn(shared, made.namespace) };
}

const accessOn = (folder: string, account: ServiceAccount): ClusterAccess =>
  new ClusterAccess({ here: { koalaMachineId: 'test-run', root: false }, folder, processes: nodeProcesses, streams: nodeStreams, tools: CLUSTER_TOOL_PATHS, serviceAccount: account });

export async function makePrivateCluster(name: string, shared: SharedK3sOf & { account: ServiceAccount }): Promise<PrivateCluster> {
  const folder = mkdtempSync(join(tmpdir(), 'koala-private-cluster-'));
  const access = accessOn(folder, shared.account);
  const host = access.own();
  const namespaces = testNamespaces(shared);
  const namespace = namespaces.name(`vc-${name}`);
  try {
    await access.kubectl(host, ['create', 'namespace', namespace]);
    const nodeAddress = (await access.kubectl(host, ['get', 'nodes', '-o', 'jsonpath={.items[0].status.addresses[?(@.type=="InternalIP")].address}'])).trim();
    await installVcluster(access, host, TEST_CHARTS, { name: RELEASE, namespace, values: valuesOn(nodeAddress) }, (ms) => new Promise((done) => { setTimeout(done, ms); }));
    const nodePort = (await access.kubectl(host, ['get', 'service', RELEASE, '-n', namespace, '-o', 'jsonpath={.spec.ports[?(@.name=="https")].nodePort}'])).trim();
    const signIn = Buffer.from(await access.kubectl(host, ['get', 'secret', vclusterSecret(RELEASE), '-n', namespace, '-o', 'jsonpath={.data.config}']), 'base64').toString('utf8');
    const admin = signIn.replace(/server: \S+/, `server: https://${nodeAddress}:${nodePort}`);
    writeFileSync(join(folder, 'admin.yaml'), admin, { mode: 0o600 });
    const inside = startedMachine(`private-${namespace}`, admin);
    await waitUntil(`the vcluster in ${namespace} to answer at ${nodeAddress}:${nodePort}`, async () => { await access.kubectl(inside, ['get', '--raw', '/readyz']); return true; }, () => controlPlaneGone(access, namespace));
    const gone = () => controlPlaneGone(access, namespace);
    await waitUntil(`the private cluster in ${namespace} to make its default account`, async () => ((await access.kubectl(inside, ['get', 'serviceaccount', 'default', '-n', 'default', '--ignore-not-found', '-o', 'name'])).trim() ? true : waiting('no default service account yet')), gone);
    await untilRolledOut((args) => access.kubectl(inside, args), 'kube-system', 'deployment/coredns', gone);
    const k3sOwn = JSON.parse(await access.kubectl(host, ['get', ...K3S_OWN, '-o', 'json'])) as { items: { apiVersion: string; kind: string; metadata: { name: string; labels?: Record<string, string> }; status?: unknown }[] };
    await access.apply(inside, k3sOwn.items.map(({ apiVersion, kind, metadata, status: _status, ...rest }) => JSON.stringify({ apiVersion, kind, metadata: { name: metadata.name, labels: metadata.labels ?? {} }, ...rest })).join('\n---\n'));
    const crds = K3S_OWN.filter((name) => name.startsWith('crd/'));
    await waitUntil(`the private cluster in ${namespace} to establish ${crds.join(', ')}`, async () => {
      const left = notEstablished(JSON.parse(await access.kubectl(inside, ['get', ...crds, '-o', 'json'])) as CrdListed);
      return left.length === 0 ? true : waiting(`${left.join(', ')} not yet established`);
    }, () => controlPlaneGone(access, namespace));
    await access.kubectl(inside, ['create', 'serviceaccount', 'koala', '-n', 'default']);
    await access.kubectl(inside, ['create', 'clusterrolebinding', 'koala', '--clusterrole=cluster-admin', '--serviceaccount=default:koala']);
    const token = (await access.kubectl(inside, ['create', 'token', 'koala', '-n', 'default', '--duration=1h'])).trim();
    const account: ServiceAccount = { host: nodeAddress, port: nodePort, caFile: join(folder, 'ca.crt'), tokenFile: join(folder, 'token') };
    writeFileSync(account.caFile, Buffer.from(/certificate-authority-data: (\S+)/.exec(admin)![1]!, 'base64').toString('utf8'), { mode: 0o600 });
    writeFileSync(account.tokenFile, token, { mode: 0o600 });
    return { namespace, address: nodeAddress, admin, account, folder, kubectl: (args) => access.kubectl(inside, [...args]), gone, stop: () => namespaces.removeAll() };
  } catch (failure) {
    await namespaces.removeAll();
    throw failure;
  }
}
