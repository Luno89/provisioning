import fs from 'fs/promises';
import { randomBytes } from 'node:crypto';
import { METRICS_CLIENT_SECRET } from '@koala/engine-core/root-client';
import { LOKI_STORE } from 'cdktf-infra/logging-values';
import { existingOnCluster, type Reach } from '../infrastructure/index.js';
import { ourTraefikTrustArgs, traefikOf, traefikTrusts, trustedProxiesOf, type HelmRelease } from '../platform/index.js';
import { lokiStoreSecretManifest, METRICS_SECRET_MISSING, MONITORING_CHARTS, monitoringNamespaces, monitoringPlan, monitoringStackEnv, monitoringStackName, TELEMETRY_SERVICES, type MetricsSending } from '../monitoring/index.js';
import { applyChartCrds } from './chart-crds.js';
import { ignore } from '@koala/engine-core/failures';
import type { ClusterSteps } from './cluster-steps.js';
import { applyWatched, untilRolledOut } from './watched-apply.js';

export interface MonitoredCluster {
  physicalName: string;
  reach: Reach;
  pool?: boolean | undefined;
  machine?: MetricsSending | undefined;
  koala?: boolean | undefined;
  edgeFrom?: string | undefined;
}

export const machineMonitoringOf = (steps: Pick<ClusterSteps, 'machineMetricsUrl'>): MetricsSending => {
  const sending = steps.machineMetricsUrl;
  if ('off' in sending) throw new Error(sending.off);
  return sending;
};

export const edgeFromOf = (steps: Pick<ClusterSteps, 'edgeFrom'>): string => {
  const from = steps.edgeFrom;
  if (typeof from !== 'string') throw new Error(from.off);
  return from;
};

export type EdgeTrust = 'applied' | 'already' | 'no Traefik' | 'k3s\'s own Traefik';

async function trustedProxiesOn(steps: Pick<ClusterSteps, 'access'>, cluster: Pick<MonitoredCluster, 'reach' | 'edgeFrom'>): Promise<string[]> {
  return trustedProxiesOf(JSON.parse(await steps.access.kubectl(cluster.reach, ['get', 'nodes', '-o', 'json'])) as unknown, cluster.edgeFrom);
}

async function edgeTrustOf(steps: Pick<ClusterSteps, 'access'>, cluster: Pick<MonitoredCluster, 'reach' | 'edgeFrom'>): Promise<{ kind: Exclude<EdgeTrust, 'applied'> } | { kind: 'behind'; version: string; trusted: string[] }> {
  const traefik = traefikOf(JSON.parse(await steps.access.helm(cluster.reach, ['list', '-A', '-o', 'json'])) as HelmRelease[]);
  if (traefik.kind === 'none') return { kind: 'no Traefik' };
  if (traefik.kind === 'k3s') return { kind: 'k3s\'s own Traefik' };
  const trusted = await trustedProxiesOn(steps, cluster);
  const values: unknown = JSON.parse(await steps.access.helm(cluster.reach, ['get', 'values', 'traefik', '-n', 'traefik', '-o', 'json']));
  return traefikTrusts(values, trusted) ? { kind: 'already' } : { kind: 'behind', version: traefik.version, trusted };
}

export async function edgeTrusted(steps: Pick<ClusterSteps, 'access'>, cluster: Pick<MonitoredCluster, 'reach' | 'edgeFrom'>): Promise<EdgeTrust> {
  const trust = await edgeTrustOf(steps, cluster);
  if (trust.kind !== 'behind') return trust.kind;
  await steps.access.helm(cluster.reach, ourTraefikTrustArgs(trust.version, trust.trusted));
  return 'applied';
}

export interface MonitoringSaid {
  logFile?: string | undefined;
  report?: ((line: string) => void) | undefined;
  signal?: AbortSignal | undefined;
  /** With no network the observability charts cannot be downloaded. When true, a chart the install could not fetch degrades that part (reported, not failed) instead of failing the whole monitoring piece, so the core — prometheus and grafana — still settles up. */
  degradeOffline?: boolean | undefined;
}

const hasChartBlock = (text: unknown): boolean => typeof text === 'string' && (text.includes('could not download chart') || text.includes('is not a valid chart repository or cannot be reached'));

const chartDownloadBlocked = (err: unknown): boolean => {
  let e: unknown = err;
  for (let depth = 0; depth < 6 && e; depth += 1) {
    if (hasChartBlock((e as { message?: unknown })?.message) || hasChartBlock((e as { stdout?: unknown })?.stdout) || hasChartBlock((e as { stderr?: unknown })?.stderr)) return true;
    e = (e as { cause?: unknown })?.cause;
  }
  return false;
};

async function monitoringPlanOn(steps: Pick<ClusterSteps, 'access'>, cluster: Pick<MonitoredCluster, 'reach' | 'pool'> & { machine?: unknown }) {
  const kubectl = (args: string[]) => steps.access.kubectl(cluster.reach, args);
  const serviceExists = (name: string) => kubectl(['get', 'service', name, '-n', 'monitoring', '--ignore-not-found', '-o', 'name']).then((out) => out.trim() !== '');
  const [apiResources, blackbox, ingressClasses, collector, tempo, listed, lokiStore] = await Promise.all([
    kubectl(['api-resources', '--api-group=monitoring.coreos.com', '-o', 'name']),
    serviceExists('blackbox-exporter'),
    kubectl(['get', 'ingressclass', '-o', 'name']),
    serviceExists(TELEMETRY_SERVICES.collector),
    serviceExists(TELEMETRY_SERVICES.tempo),
    steps.access.helm(cluster.reach, ['list', '-n', MONITORING_CHARTS.namespace, '-o', 'json']),
    kubectl(['get', 'statefulset', LOKI_STORE.statefulSet, '-n', MONITORING_CHARTS.namespace, '--ignore-not-found', '-o', 'jsonpath={.spec.template.spec.containers[0].image}']),
  ]);
  const charts = Object.fromEntries((JSON.parse(listed) as { name: string; chart: string }[]).map((release) => [release.name, release.chart]));
  return monitoringPlan({ apiResources, blackbox, ingressClasses, telemetry: { collector, tempo }, charts, lokiStore: lokiStore.trim() }, cluster.pool, Boolean(cluster.machine));
}

async function lokiStoreSignIn(kubectl: (args: string[]) => Promise<string>, apply: (manifest: string) => Promise<string>): Promise<void> {
  const kept = await kubectl(['get', 'secret', LOKI_STORE.secret, '-n', MONITORING_CHARTS.namespace, '--ignore-not-found', '-o', 'name']);
  if (kept.trim() !== '') return;
  await apply(JSON.stringify(lokiStoreSecretManifest({ user: randomBytes(12).toString('hex'), password: randomBytes(32).toString('hex') })));
}

export async function monitoringMissing(steps: Pick<ClusterSteps, 'access'>, cluster: Pick<MonitoredCluster, 'reach' | 'pool' | 'edgeFrom'> & { machine: boolean }): Promise<boolean> {
  if ((await monitoringPlanOn(steps, cluster)).stacks.length > 0) return true;
  return (await edgeTrustOf(steps, cluster)).kind === 'behind';
}

export async function installClusterMonitoring(steps: Pick<ClusterSteps, 'access' | 'infra'>, cluster: MonitoredCluster, said: MonitoringSaid = {}): Promise<void> {
  const { logFile, report, signal, degradeOffline } = said;
  const plan = await monitoringPlanOn(steps, cluster);
  if (plan.keepIngress) {
    const trust = await edgeTrusted(steps, cluster);
    if (trust === 'applied') report?.(`${cluster.physicalName}'s Traefik now believes the address a person reached an app at only from this Koala's edge`);
    if (trust === 'k3s\'s own Traefik') report?.(`${cluster.physicalName} routes through k3s's own Traefik, which Koala leaves as it is, so its apps are not told when a person reached them over https`);
  }
  if (plan.stacks.length === 0) return;
  const kubectl = (args: string[]) => steps.access.kubectl(cluster.reach, args);
  if (cluster.machine) {
    const secret = await kubectl(['get', 'secret', METRICS_CLIENT_SECRET.name, '-n', METRICS_CLIENT_SECRET.namespace, '--ignore-not-found', '-o', 'name']);
    if (secret.trim() === '') throw new Error(METRICS_SECRET_MISSING(cluster.physicalName));
  }
  if (plan.crdsFirst) await applyChartCrds(steps.access, cluster.reach, MONITORING_CHARTS.stack, MONITORING_CHARTS.repo);
  const existing = existingOnCluster(monitoringNamespaces('cluster', plan.keepIngress), JSON.parse(await kubectl(['get', 'namespaces', '-o', 'json'])) as unknown, [], []);
  const env = monitoringStackEnv({ ...cluster, kubeconfigPath: await steps.access.kubeconfigOf(cluster.reach) }, plan.keepIngress, existing, await trustedProxiesOn(steps, cluster));
  const log = (line: string) => {
    report?.(line);
    if (logFile) void fs.appendFile(logFile, `[monitoring] ${line}\n`).catch(ignore('the log only shows progress, and the work goes on without it'));
  };
  log(`${cluster.physicalName} ${cluster.pool ? 'is watched by Koala\'s servers; installing what its apps need' : cluster.machine ? 'sends its metrics to this Koala; installing what collects them' : `has no monitoring yet; installing ${plan.stacks.join(' and ')}`}`);
  for (const part of plan.stacks) {
    const watched = { what: `the monitoring of ${cluster.physicalName}`, reach: cluster.reach, namespaces: monitoringNamespaces(part, plan.keepIngress), log, signal };
    if (part === 'observability') await lokiStoreSignIn(kubectl, (manifest) => steps.access.apply(cluster.reach, manifest));
    try {
      await applyWatched(steps, monitoringStackName(cluster.physicalName, part), { env, ...(logFile ? { logFile } : {}) }, watched);
      await untilRolledOut(steps, watched);
    } catch (err) {
      if (part !== 'observability' || !degradeOffline || !chartDownloadBlocked(err)) throw err;
      log(`${cluster.physicalName}'s observability — its logs and traces — stays degraded: the charts for it could not be downloaded with no network, so prometheus and grafana keep running as before`);
    }
  }
}
