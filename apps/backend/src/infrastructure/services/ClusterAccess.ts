import { kube, KUBE_TOOLS, writtenKubeconfig, type ChartCluster, type ClusterCommandFailed, type Kube, type KubeAt, type KubeTools, type Watch } from '@koala/provision';
import { processScratch } from '@koala/engine-core/files';
import { decryptValue, nodeProcesses, nodeStreams, stillDown, type DependencyCheck, type DependencyReporter, type Followed, type Io, type PlatformRole, type Processes, type SecretKey, type Streams, type ClusterSettings } from '../../platform/index.js';
import { nodePortsOf } from '../lib/node-ports.js';
import { machineToStart, ownReach, placeOf, serviceAccountKubeconfig, type HandOver, type Here, type Reach, type ServiceAccount, type WhyUnreachable } from '../lib/cluster-places.js';
import type { InfrastructureStore } from '../store.js';

export class ClusterUnreachable extends Error {
  constructor(readonly clusterId: string, readonly why: WhyUnreachable, message: string) {
    super(message);
    this.name = 'ClusterUnreachable';
  }
}

export interface ClusterAccessDeps {
  here: Here;
  folder: string;
  processes: Processes;
  streams: Streams;
  tools: KubeTools;
  clusters?: Pick<InfrastructureStore, 'getClusters'> | undefined;
  dataKey?: SecretKey | undefined;
  serviceAccount?: ServiceAccount | undefined;
  rootKubeconfig?: string | undefined;
  chartSources?: string | undefined;
}

export type Target = Reach | string;

const clusterIdOf = (target: Target): string => (typeof target === 'string' ? target : target.clusterId);

export class ClusterAccess {
  private reporter: DependencyReporter | undefined;
  private readonly kube: Kube;

  constructor(private readonly deps: ClusterAccessDeps) {
    this.kube = kube({
      processes: deps.processes,
      streams: deps.streams,
      tools: deps.tools,
      ...(deps.chartSources === undefined ? {} : { chartSources: deps.chartSources }),
      answered: (clusterId, outcome) => this.heard(clusterId, outcome),
    });
  }

  reportTo(reporter: DependencyReporter): void {
    this.reporter = reporter;
  }

  get here(): Here {
    return this.deps.here;
  }

  ownId(): string | undefined {
    return ownReach(this.deps.here)?.clusterId;
  }

  own(): Reach {
    const reach = ownReach(this.deps.here);
    if (!reach) throw new ClusterUnreachable('own', 'no-account', 'this process runs in no cluster of its own: it is not root and was named neither the machine it runs on (INSTANCE_MACHINE_ID) nor its place on Koala\'s servers (POOL with INSTANCE_NAME)');
    return reach;
  }

  async handOver(clusterId: string): Promise<HandOver> {
    const machine = machineToStart(clusterId, await this.record(clusterId), this.deps.here);
    return machine ? { clusterId, machine } : { clusterId, reach: await this.reach(clusterId) };
  }

  private async record(clusterId: string) {
    return this.deps.clusters ? (await this.deps.clusters.getClusters()).find((cluster) => cluster.id === clusterId) : undefined;
  }

  async reach(clusterId: string): Promise<Reach> {
    const record = await this.record(clusterId);
    const place = placeOf(clusterId, record, this.deps.here);
    if (place.kind === 'unreachable' && place.why === 'unknown' && !this.deps.clusters) throw new ClusterUnreachable(clusterId, 'no-records', 'this process holds no cluster records; the workflow that sent the work hands over how to reach the cluster');
    switch (place.kind) {
      case 'unreachable':
        throw new ClusterUnreachable(clusterId, place.why, place.reason);
      case 'koala':
        return { clusterId, kind: 'koala' };
      case 'root':
        return { clusterId, kind: 'root' };
      case 'machine':
        if (!this.deps.dataKey) throw new ClusterUnreachable(clusterId, 'no-key', 'this process holds no data key, so it cannot open a machine\'s kubeconfig');
        return { clusterId, kind: 'machine', kubeconfig: decryptValue(place.sealed, this.deps.dataKey) };
    }
  }

  async kubeconfigOf(target: Target): Promise<string> {
    const reach = typeof target === 'string' ? await this.reach(target) : target;
    switch (reach.kind) {
      case 'koala':
        if (!this.deps.serviceAccount) throw new ClusterUnreachable(reach.clusterId, 'no-account', 'this process is not running inside Koala\'s cluster, so it has no account there to reach it with');
        return writtenKubeconfig(this.deps.folder, 'koala', serviceAccountKubeconfig(this.deps.serviceAccount));
      case 'machine':
        return writtenKubeconfig(this.deps.folder, `machine-${reach.clusterId}`, reach.kubeconfig);
      case 'root':
        if (!this.deps.rootKubeconfig) throw new ClusterUnreachable(reach.clusterId, 'not-configured', 'root was given no kubeconfig for its own cluster');
        return this.deps.rootKubeconfig;
    }
  }

  async kubectl(target: Target, args: readonly string[], input?: string): Promise<string> {
    return this.kube.kubectl(await this.at(target), args, input);
  }

  async helm(target: Target, args: readonly string[]): Promise<string> {
    return this.kube.helm(await this.at(target), args);
  }

  chartCluster(target: Target): ChartCluster {
    return {
      helm: (args) => this.helm(target, args),
      kubectl: (args) => this.kubectl(target, args),
      watch: (path, heard) => this.watch(target, path, heard),
    };
  }

  async apply(target: Target, manifest: string, options: { serverSide?: boolean } = {}): Promise<string> {
    return this.kube.apply(await this.at(target), manifest, options);
  }

  async pipe(target: Target, args: readonly string[], input: NodeJS.ReadableStream): Promise<string> {
    return this.kube.pipe(await this.at(target), args, input);
  }

  packageChart(chartDir: string, out: string): Promise<void> {
    return this.kube.packageChart(chartDir, out);
  }

  renderChart(args: readonly string[]): Promise<string> {
    return this.kube.renderChart(args);
  }

  async start(target: Target, args: readonly string[], io?: Io): Promise<Followed> {
    return this.kube.start(await this.at(target), args, io);
  }

  async follow(target: Target, args: readonly string[], onOutput: (chunk: string) => void): Promise<Followed> {
    return this.kube.follow(await this.at(target), args, onOutput);
  }

  async watch(target: Target, path: string, heard: (chunk: string) => void): Promise<Watch> {
    return this.kube.watch(await this.at(target), path, heard);
  }

  private async at(target: Target): Promise<KubeAt> {
    return { clusterId: clusterIdOf(target), kubeconfig: await this.kubeconfigOf(target) };
  }

  private heard(clusterId: string, outcome: { ok: true } | { ok: false; error: ClusterCommandFailed }): void {
    if (clusterId !== this.ownId()) return;
    if (outcome.ok) {
      if (!this.deps.here.root) this.reporter?.answered('cluster');
    } else this.reporter?.failed('cluster', outcome.error);
  }
}

export interface RecordRunners {
  kubectl(cluster: { id: string }, args: readonly string[]): Promise<string>;
  helm(cluster: { id: string }, args: readonly string[]): Promise<string>;
  apply(cluster: { id: string }, manifest: string): Promise<void>;
}

export const runnersByRecord = (access: Pick<ClusterAccess, 'kubectl' | 'helm' | 'apply'>): RecordRunners => ({
  kubectl: (cluster, args) => access.kubectl(cluster.id, args),
  helm: (cluster, args) => access.helm(cluster.id, args),
  apply: async (cluster, manifest) => { await access.apply(cluster.id, manifest); },
});

export interface ClusterAccessFrom {
  role: PlatformRole;
  clusters?: Pick<InfrastructureStore, 'getClusters'> | undefined;
  dataKey?: SecretKey | undefined;
}

export const ownClusterAnswers = (access: Pick<ClusterAccess, 'kubectl' | 'own'>): DependencyCheck => async () => {
  await access.kubectl(access.own(), ['get', '--raw', '/readyz']);
};

export type TakesConnection = (host: string, port: number) => Promise<void>;

export const rootClusterAnswers = (access: Pick<ClusterAccess, 'kubectl' | 'own'>, takes: TakesConnection): DependencyCheck => async () => {
  await ownClusterAnswers(access)();
  const ports = nodePortsOf(JSON.parse(await access.kubectl(access.own(), ['get', 'services', '--all-namespaces', '-o', 'json'])) as unknown);
  const refused = (await Promise.all(ports.map(async ({ service, port }) => {
    const failed = await takes('127.0.0.1', port).then(() => undefined, (err: unknown) => (err instanceof Error ? err.message : String(err)));
    return failed === undefined ? undefined : `${service}:${port} (${failed})`;
  }))).filter((line): line is string => line !== undefined);
  if (refused.length) throw stillDown(`root's node ports take no connection on its loopback yet: ${refused.join(', ')}`);
};

export function clusterAccessOfKubeconfig(kubeconfig: string, clusterId: string): { access: ClusterAccess; target: Reach } {
  const folder = processScratch('koala-clusters');
  return {
    access: new ClusterAccess({ here: { root: false }, folder, processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS }),
    target: { clusterId, kind: 'machine', kubeconfig },
  };
}

export function clusterAccessFrom(settings: ClusterSettings, from: ClusterAccessFrom): ClusterAccess {
  const folder = processScratch('koala-clusters');
  const root = from.role === 'root';
  return new ClusterAccess({
    here: settings.here,
    folder,
    processes: nodeProcesses,
    streams: nodeStreams,
    tools: KUBE_TOOLS,
    clusters: from.clusters,
    dataKey: from.dataKey,
    serviceAccount: settings.serviceAccount,
    rootKubeconfig: root && typeof settings.rootKubeconfig === 'string' ? settings.rootKubeconfig : undefined,
    chartSources: settings.chartSources,
  });
}
