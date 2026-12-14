import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ignore } from '@koala/engine-core/failures';
import type { GpuVendor } from '@koala/engine-core';
import { Hopeless, type Judged } from '@koala/engine-core/until';
import { logTail, rolledOut, rolloutOfOne, whyPodsWait, type ChartCluster, type CrashTries, type Listed, type PodWhy, type Resource, type Rollout } from '@koala/provision';
import { advertisedGpus, GPU_PLUGINS, gpuPluginState, runtimeRefused, type Reach } from '../infrastructure/index.js';
import type { ClusterSteps } from './cluster-steps.js';
import { handedReach } from './handed-reach.js';

export interface VerifyGpuRuntimeArgs {
  clusterId: string;
  reach?: Reach | undefined;
  vendor?: GpuVendor | undefined;
  resource?: string | undefined;
  count?: number | undefined;
  machine?: string | undefined;
  logFile?: string | undefined;
}

export class GpusCannotRun extends Error {
  constructor(readonly why: string) {
    super(why);
    this.name = 'GpusCannotRun';
  }
}

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

export function previousLogs(cluster: Pick<ChartCluster, 'kubectl'>, namespace: string): (previous: NonNullable<PodWhy['previous']>) => Promise<string> {
  const logs = new Map<string, Promise<string>>();
  return ({ pod, container, restarts }) => {
    const key = `${pod}/${container}/${restarts}`;
    const read = logs.get(key) ?? logTail(cluster, ['logs', pod, '-n', namespace, '-c', container, '--previous'], ' before it last ended');
    logs.set(key, read);
    return read;
  };
}

export async function VerifyGpuRuntimeActivity(args: VerifyGpuRuntimeArgs, steps: Pick<ClusterSteps, 'access'>): Promise<void> {
  if (!args.count || args.count < 1) throw new GpusCannotRun('the deploy did not say how many GPUs it uses: deploy it again, saying 1 or more. Koala runs no model on CPU.');
  if (!args.vendor) throw new GpusCannotRun('the deploy did not say which GPUs it uses: deploy it again, and Koala takes them from what the machine reports');
  if (!args.resource) throw new GpusCannotRun('the deploy did not say which resource its GPUs are offered to pods under: deploy it again, and Koala takes it from what the machine reports');
  const resource = args.resource;
  const reach = handedReach(args);
  const machine = args.machine ?? args.clusterId;
  const plugin = GPU_PLUGINS[args.vendor];
  let noted: Promise<void> = Promise.resolve();
  const note = (line: string): Promise<void> => {
    noted = noted.then(() => (args.logFile ? appendFile(args.logFile, line.split('\n').map((one) => `[gpus] ${one}\n`).join('')).catch(ignore('the log only shows progress, and the readying goes on without it')) : undefined));
    return noted;
  };

  await steps.access.apply(reach, await readFile(path.join(REPO, plugin.manifest), 'utf8'));
  const want = { vendor: args.vendor, resource, count: args.count };
  const tries: CrashTries = {};
  const namespace = encodeURIComponent(plugin.namespace);
  const resources: Resource[] = [
    { kind: 'Node', path: '/api/v1/nodes' },
    { kind: 'DaemonSet', path: `/apis/apps/v1/namespaces/${namespace}/daemonsets`, fieldSelector: `metadata.name=${plugin.daemonSet}` },
    { kind: 'Pod', path: `/api/v1/namespaces/${namespace}/pods`, labelSelector: plugin.selector },
    { kind: 'Event', path: `/api/v1/namespaces/${namespace}/events`, fieldSelector: 'involvedObject.kind=Pod' },
  ];
  const cluster = steps.access.chartCluster(reach);
  const previousLog = previousLogs(cluster, plugin.namespace);
  let failed: string | undefined;
  const judge = (listed: Listed): Judged<number> | Promise<Judged<number>> => {
    const of = (kind: string) => listed.items.filter((item) => item.kind === kind);
    const refused = runtimeRefused({ items: of('Event') });
    const rollout: Rollout = refused ? { state: 'hopeless', reason: refused } : rolloutOfOne({ items: [...of('DaemonSet'), ...of('Pod')] }, `daemonset/${plugin.daemonSet}`, tries);
    const advertised = advertisedGpus({ items: of('Node') }, resource);
    const whys = rollout.state === 'done' ? [] : whyPodsWait(of('Pod'), of('Event'), rollout.state === 'hopeless' ? rollout.reason : rollout.waiting);
    const decide = (lines: readonly string[]): Judged<number> => {
      const state = gpuPluginState(want, advertised, rollout, machine, lines.join('\n'));
      if (state.state === 'ready') return { done: advertised };
      if (state.state === 'failed') {
        failed = state.reason;
        return { hopeless: state.reason };
      }
      return { waiting: state.reason };
    };
    if (!whys.some((one) => one.previous)) return decide(whys.map((one) => one.line));
    return Promise.all(whys.map(async (one) => `${one.line}${one.previous ? await previousLog(one.previous) : ''}`)).then(decide);
  };
  let advertised: number;
  try {
    advertised = await rolledOut(cluster, `the ${plugin.label} GPUs of ${machine} could not be watched`, resources, judge, (line) => void note(line));
  } catch (err) {
    if (!(err instanceof Hopeless)) throw err;
    await noted;
    throw new GpusCannotRun(failed ?? err.message);
  }
  await note(`${machine} advertises ${advertised} ${plugin.label} GPU${advertised === 1 ? '' : 's'} to the scheduler, as ${resource}`);
}
