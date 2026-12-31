import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseAllDocuments } from 'yaml';
import { afterAll, describe, expect, it } from 'vitest';
import { KUBE_TOOLS } from '@koala/provision';
import { chartRepositoryFor } from '@koala/provision/chart-sources';
import { nodeProcesses, nodeStreams } from '../../platform/index.js';
import { keptCharts } from '../testing/kept-charts.js';
import { koalaRightsIn, type PodAllowances } from '../../platform/testing/pod-rights.js';
import { buildAppEnv } from '../lib/app-env.js';
import { ClusterAccess } from './ClusterAccess.js';

interface Release { name: string; chart: string; repository?: string; version?: string; set?: { name: string; value: string }[]; values?: string[] }
interface Synthed { resource: { helm_release?: Record<string, Release>; kubernetes_service_account?: Record<string, { metadata: { name: string }; automount_service_account_token?: boolean }> } }
interface Manifest { kind?: string; metadata?: { name?: string } }

const REPO = resolve(import.meta.dirname, '../../../../../');
const CDKTF = join(REPO, 'packages', 'cdktf-infra');
const folder = await mkdtemp(join(tmpdir(), 'koala-chart-pods-'));
const charts = await keptCharts();
afterAll(async () => {
  await charts.close();
  await rm(folder, { recursive: true, force: true });
});

const keptHere = async ({ chart, repository, version }: Release): Promise<string[]> => {
  if (repository) return [chart, '--repo', chartRepositoryFor(repository, charts.url), '--version', version!];
  const file = await charts.file(basename(chart));
  expect(basename(file), `${chart} is kept at another version than the app installs`).toBe(`${basename(chart)}-${version}.tgz`);
  return [file];
};
const access = new ClusterAccess({ here: { root: false }, folder, processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS });

const synthesized = async (appType: string): Promise<Synthed> => {
  const out = await mkdtemp(join(folder, `${appType}-`));
  const env = buildAppEnv({ serviceType: 'NodePort', physicalName: 'desk', strategy: 'helm', namespace: appType, deploymentId: 'd1', kubeconfigPath: join(folder, 'kubeconfig'), appType, storageEnv: {} });
  const synth = await nodeProcesses.run({ command: join(REPO, 'node_modules', '.bin', 'tsx'), args: ['main.ts'], cwd: CDKTF, env: { ...env, CDKTF_OUTDIR: out } });
  if (synth.code !== 0) throw new Error(`the ${appType} app did not synthesize: ${synth.stderr.trim() || synth.stdout.trim()}`);
  return JSON.parse(await readFile(join(out, 'stacks', 'app-desk-d1', 'cdk.tf.json'), 'utf8')) as Synthed;
};

const builtAs = async (appType: string): Promise<Manifest[]> => {
  const synthed = await synthesized(appType);
  const releases = Object.values(synthed.resource.helm_release ?? {});
  expect(releases.length).toBe(1);
  const release = releases[0]!;
  expect(release.version ?? '', `${release.chart} is installed at no pinned version`).toMatch(/\d/);
  const valueFiles = await Promise.all((release.values ?? []).map(async (values, at) => {
    const file = join(folder, `${appType}-values-${at}.yaml`);
    await writeFile(file, values);
    return file;
  }));
  const rendered = await access.renderChart([
    release.name, ...(await keptHere(release)), '--namespace', appType,
    ...valueFiles.flatMap((file) => ['-f', file]),
    ...(release.set ?? []).flatMap((value) => ['--set', `${value.name}=${value.value}`]),
  ]);
  const accounts = Object.values(synthed.resource.kubernetes_service_account ?? {}).map((account) => ({
    kind: 'ServiceAccount', metadata: { name: account.metadata.name }, ...(account.automount_service_account_token === undefined ? {} : { automountServiceAccountToken: account.automount_service_account_token }),
  }));
  return [...parseAllDocuments(rendered).map((document) => document.toJSON() as Manifest | null).filter((manifest): manifest is Manifest => manifest !== null), ...accounts];
};

const POD_KINDS = new Set(['Pod', 'Job', 'Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet']);

const problemsIn = (manifests: Manifest[], allowed: Record<string, PodAllowances>): string[] => {
  const nameOf = (manifest: Manifest): string => `${manifest.kind}/${manifest.metadata?.name}`;
  const accounts = manifests.filter((manifest) => manifest.kind === 'ServiceAccount');
  const pods = manifests.filter((manifest) => POD_KINDS.has(manifest.kind ?? ''));
  return [
    ...(pods.length === 0 ? ['the chart renders no pod'] : []),
    ...pods.flatMap((pod) => koalaRightsIn([pod, ...accounts], allowed[nameOf(pod)] ?? {})),
    ...Object.keys(allowed).filter((name) => !pods.some((pod) => nameOf(pod) === name)).map((name) => `${name} is not in what the chart renders`),
  ];
};

const readsTheCluster = (account: string, why: string): PodAllowances => ({ account, needsApi: why });

describe('the pods a Helm chart app renders, with the values Koala passes, run as nothing of Koala\'s', () => {
  it('WordPress: its chart\'s own accounts, no token, nothing privileged, nothing of the host', async () => {
    expect(problemsIn(await builtAs('wordpress'), {
      'Deployment/wordpress': { account: 'wordpress' },
      'StatefulSet/wordpress-mariadb': { account: 'wordpress-mariadb' },
    })).toEqual([]);
  });

  it('Traefik: its own account, with a token only because it routes by what the cluster holds', async () => {
    expect(problemsIn(await builtAs('traefik'), {
      'Deployment/traefik': readsTheCluster('traefik', 'Traefik watches the cluster\'s Ingresses and Services to route to them'),
    })).toEqual([]);
  });

  it('Prometheus: only the pods that read the cluster hold a token, and only the node exporter reads the host, for the host\'s metrics', async () => {
    expect(problemsIn(await builtAs('prometheus'), {
      'Deployment/prometheus-kube-prometheus-operator': readsTheCluster('prometheus-kube-prometheus-operator', 'the operator makes Prometheus and Alertmanager from their resources'),
      'Deployment/prometheus-kube-state-metrics': readsTheCluster('prometheus-kube-state-metrics', 'kube-state-metrics measures the cluster\'s objects'),
      'Deployment/prometheus-grafana': readsTheCluster('prometheus-grafana', 'Grafana\'s sidecars read its dashboards and data sources from ConfigMaps'),
      'DaemonSet/prometheus-prometheus-node-exporter': { account: 'prometheus-prometheus-node-exporter', readsTheHost: 'the node exporter measures the machine itself: its network, processes and filesystems' },
      'Job/prometheus-kube-prometheus-admission-create': readsTheCluster('prometheus-kube-prometheus-admission', 'it writes the admission webhook\'s certificate into a Secret'),
      'Job/prometheus-kube-prometheus-admission-patch': readsTheCluster('prometheus-kube-prometheus-admission', 'it hands the admission webhooks their certificate'),
    })).toEqual([]);
  });
});
