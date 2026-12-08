import { basename, join, resolve } from 'node:path';
import type { ChartCluster, Watch } from '@koala/provision';
import { processScratch, writePrivate } from '@koala/engine-core/files';
import { decryptValue, nodeProcesses, nodeStreams, stillDown, type DependencyCheck, type DependencyReporter, type Followed, type Io, type PlatformRole, type ProcessResult, type ProcessRun, type Processes, type SecretKey, type Streams, type ClusterSettings } from '../../platform/index.js';
import { lostCreateRace } from '../lib/apply-races.js';
import { helmArgsFor } from '../lib/chart-sources.js';
import { nodePortsOf } from '../lib/node-ports.js';
import { machineToStart, ownReach, placeOf, serviceAccountKubeconfig, type HandOver, type Here, type Reach, type ServiceAccount, type WhyUnreachable } from '../lib/cluster-places.js';
import type { InfrastructureStore } from '../store.js';

export class ClusterUnreachable extends Error {
  constructor(readonly clusterId: string, readonly why: WhyUnreachable, message: string) {
    super(message);
    this.name = 'ClusterUnreachable';
  }
}

export class ClusterCommandFailed extends Error {
  constructor(readonly clusterId: string, readonly run: ProcessRun, readonly result: ProcessResult) {
    super(result.stderr.trim() || result.stdout.trim() || `${basename(run.command)} on ${clusterId} exited ${result.code}`);
    this.name = 'ClusterCommandFailed';
  }
}

export interface ClusterAccessDeps {
  here: Here;
  folder: string;
  processes: Processes;
  streams: Streams;
  tools: { kubectl: string; helm: string };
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

  constructor(private readonly deps: ClusterAccessDeps) {}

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
        return this.written('koala', serviceAccountKubeconfig(this.deps.serviceAccount));
      case 'machine':
        return this.written(`machine-${reach.clusterId}`, reach.kubeconfig);
      case 'root':
        if (!this.deps.rootKubeconfig) throw new ClusterUnreachable(reach.clusterId, 'not-configured', 'root was given no kubeconfig for its own cluster');
        return this.deps.rootKubeconfig;
    }
  }

  async kubectl(target: Target, args: readonly string[], input?: string): Promise<string> {
    return this.ran(target, await this.run(target, this.deps.tools.kubectl, args, input));
  }

  async helm(target: Target, args: readonly string[]): Promise<string> {
    return this.ran(target, await this.run(target, this.deps.tools.helm, helmArgsFor(args, this.deps.chartSources)));
  }

  chartCluster(target: Target): ChartCluster {
    return {
      helm: (args) => this.helm(target, args),
      kubectl: (args) => this.kubectl(target, args),
      watch: (path, heard) => this.watch(target, path, heard),
    };
  }

  async apply(target: Target, manifest: string, options: { serverSide?: boolean } = {}): Promise<string> {
    const run = await this.run(target, this.deps.tools.kubectl, options.serverSide ? ['apply', '--server-side', '--force-conflicts', '-f', '-'] : ['apply', '-f', '-'], manifest);
    const first = await this.deps.processes.run(run);
    if (first.code !== 0 && lostCreateRace(first.stderr)) return this.ran(target, run);
    return this.answered(target, run, first);
  }

  async pipe(target: Target, args: readonly string[], input: NodeJS.ReadableStream): Promise<string> {
    const run = await this.run(target, this.deps.tools.kubectl, args);
    return this.answered(target, run, await this.deps.streams.pipe(run, input));
  }

  private async ran(target: Target, run: ProcessRun): Promise<string> {
    return this.answered(target, run, await this.deps.processes.run(run));
  }

  private answered(target: Target, run: ProcessRun, result: ProcessResult): string {
    const clusterId = clusterIdOf(target);
    const own = clusterId === this.ownId() ? this.reporter : undefined;
    if (result.code === 0) {
      if (!this.deps.here.root) own?.answered('cluster');
      return result.stdout;
    }
    const failed = new ClusterCommandFailed(clusterId, run, result);
    own?.failed('cluster', failed);
    throw failed;
  }

  async packageChart(chartDir: string, out: string): Promise<void> {
    await this.helmHere(['package', chartDir, '-d', out], `helm package of ${chartDir}`);
  }

  renderChart(args: readonly string[]): Promise<string> {
    return this.helmHere(['template', ...args], `helm template of ${args[1] ?? 'a chart'}`);
  }

  private async helmHere(args: readonly string[], what: string): Promise<string> {
    const result = await this.deps.processes.run({ command: this.deps.tools.helm, args: [...args] });
    if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || `${what} exited ${result.code}`);
    return result.stdout;
  }

  async start(target: Target, args: readonly string[], io?: Io): Promise<Followed> {
    return this.deps.streams.start(await this.run(target, this.deps.tools.kubectl, args), io);
  }

  async follow(target: Target, args: readonly string[], onOutput: (chunk: string) => void): Promise<Followed> {
    return this.deps.streams.follow(await this.run(target, this.deps.tools.kubectl, args), onOutput);
  }

  async watch(target: Target, path: string, heard: (chunk: string) => void): Promise<Watch> {
    const followed = await this.follow(target, ['get', `--raw=${path}`], heard);
    return { stop: () => followed.stop(), ended: followed.ended.then(({ code, stderr }) => ({ code, stderr })) };
  }

  private async run(target: Target, command: string, args: readonly string[], input?: string): Promise<ProcessRun> {
    return { command, args: ['--kubeconfig', await this.kubeconfigOf(target), ...args], input };
  }

  private async written(name: string, kubeconfig: string): Promise<string> {
    const where = join(this.deps.folder, `kubeconfig-${name}`);
    await writePrivate(where, kubeconfig);
    return where;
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

const REPO = resolve(import.meta.dirname, '../../../../../');

export const CLUSTER_TOOL_PATHS = { kubectl: join(REPO, 'bin', 'kubectl'), helm: join(REPO, 'bin', 'helm') } as const;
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
    access: new ClusterAccess({ here: { root: false }, folder, processes: nodeProcesses, streams: nodeStreams, tools: CLUSTER_TOOL_PATHS }),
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
    tools: CLUSTER_TOOL_PATHS,
    clusters: from.clusters,
    dataKey: from.dataKey,
    serviceAccount: settings.serviceAccount,
    rootKubeconfig: root && typeof settings.rootKubeconfig === 'string' ? settings.rootKubeconfig : undefined,
    chartSources: settings.chartSources,
  });
}
