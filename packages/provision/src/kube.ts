import { basename, join, resolve } from 'node:path';
import { writePrivate } from '@koala/engine-core/files';
import type { Followed, Io, ProcessResult, ProcessRun, Processes, Streams } from '@koala/engine-core/processes';
import { lostCreateRace } from './apply-races.js';
import type { ChartCluster } from './chart.js';
import { helmArgsFor } from './chart-sources.js';
import type { Watch } from './informer.js';
import type { Kubectl } from './k3s.js';

export interface KubeTools {
  kubectl: string;
  helm: string;
}

const BIN = resolve(import.meta.dirname, '../../../bin');

export const KUBE_TOOLS: KubeTools = { kubectl: join(BIN, 'kubectl'), helm: join(BIN, 'helm') };

export class ClusterCommandFailed extends Error {
  constructor(readonly clusterId: string, readonly run: ProcessRun, readonly result: ProcessResult) {
    super(result.stderr.trim() || result.stdout.trim() || `${basename(run.command)} on ${clusterId} exited ${result.code}`);
    this.name = 'ClusterCommandFailed';
  }
}

export interface KubeAt {
  clusterId: string;
  kubeconfig: string;
}

type Answered = { ok: true } | { ok: false; error: ClusterCommandFailed };

export interface KubeDeps {
  processes: Processes;
  streams: Streams;
  tools: KubeTools;
  chartSources?: string;
  answered?: (clusterId: string, outcome: Answered) => void;
}

export interface Kube {
  kubectl(at: KubeAt, args: readonly string[], input?: string): Promise<string>;
  helm(at: KubeAt, args: readonly string[]): Promise<string>;
  apply(at: KubeAt, manifest: string, options?: { serverSide?: boolean }): Promise<string>;
  pipe(at: KubeAt, args: readonly string[], input: NodeJS.ReadableStream): Promise<string>;
  start(at: KubeAt, args: readonly string[], io?: Io): Promise<Followed>;
  follow(at: KubeAt, args: readonly string[], onOutput: (chunk: string) => void): Promise<Followed>;
  watch(at: KubeAt, path: string, heard: (chunk: string) => void): Promise<Watch>;
  chartCluster(at: KubeAt): ChartCluster;
  packageChart(chartDir: string, out: string): Promise<void>;
  indexCharts(folder: string, url: string): Promise<void>;
  renderChart(args: readonly string[], values?: string): Promise<string>;
}

export function kube(deps: KubeDeps): Kube {
  const run = (at: KubeAt, command: string, args: readonly string[], input?: string): ProcessRun =>
    ({ command, args: ['--kubeconfig', at.kubeconfig, ...args], input });

  const answered = (at: KubeAt, ran: ProcessRun, result: ProcessResult): string => {
    if (result.code === 0) {
      deps.answered?.(at.clusterId, { ok: true });
      return result.stdout;
    }
    const error = new ClusterCommandFailed(at.clusterId, ran, result);
    deps.answered?.(at.clusterId, { ok: false, error });
    throw error;
  };

  const ran = async (at: KubeAt, toRun: ProcessRun): Promise<string> => answered(at, toRun, await deps.processes.run(toRun));

  const helmHere = async (args: readonly string[], what: string, input?: string): Promise<string> => {
    const result = await deps.processes.run({ command: deps.tools.helm, args: [...args], ...(input !== undefined ? { input } : {}) });
    if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || `${what} exited ${result.code}`);
    return result.stdout;
  };

  const self: Kube = {
    kubectl: (at, args, input) => ran(at, run(at, deps.tools.kubectl, args, input)),
    helm: (at, args) => ran(at, run(at, deps.tools.helm, helmArgsFor(args, deps.chartSources))),
    async apply(at, manifest, options = {}) {
      const toRun = run(at, deps.tools.kubectl, options.serverSide ? ['apply', '--server-side', '--force-conflicts', '-f', '-'] : ['apply', '-f', '-'], manifest);
      const first = await deps.processes.run(toRun);
      if (first.code !== 0 && lostCreateRace(first.stderr)) return ran(at, toRun);
      return answered(at, toRun, first);
    },
    async pipe(at, args, input) {
      const toRun = run(at, deps.tools.kubectl, args);
      return answered(at, toRun, await deps.streams.pipe(toRun, input));
    },
    start: async (at, args, io) => deps.streams.start(run(at, deps.tools.kubectl, args), io),
    follow: async (at, args, onOutput) => deps.streams.follow(run(at, deps.tools.kubectl, args), onOutput),
    async watch(at, path, heard) {
      const followed = await self.follow(at, ['get', `--raw=${path}`], heard);
      return { stop: () => followed.stop(), ended: followed.ended.then(({ code, stderr }) => ({ code, stderr })) };
    },
    chartCluster: (at) => ({
      helm: (args) => self.helm(at, args),
      kubectl: (args) => self.kubectl(at, args),
      watch: (path, heard) => self.watch(at, path, heard),
    }),
    async packageChart(chartDir, out) {
      await helmHere(['package', chartDir, '-d', out], `helm package of ${chartDir}`);
    },
    async indexCharts(folder, url) {
      await helmHere(['repo', 'index', folder, '--url', url], `helm repo index of ${folder}`);
    },
    renderChart: (args, values) => helmHere(['template', ...args, ...(values !== undefined ? ['--values', '-'] : [])], `helm template of ${args[1] ?? 'a chart'}`, values),
  };
  return self;
}

export const kubectlAt = (runner: Kube, at: KubeAt): Kubectl => (args) => runner.kubectl(at, args);

export async function writtenKubeconfig(folder: string, name: string, kubeconfig: string): Promise<string> {
  const where = join(folder, `kubeconfig-${name}`);
  await writePrivate(where, kubeconfig);
  return where;
}
