import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MachineGpu } from '@koala/engine-core';
import { Hopeless, type Judged } from '@koala/engine-core/until';
import { apiPath } from '@koala/engine-core/url-path';
import { podsOfWorkload, podsWhy, previousLogs, rolledOut, rolloutOfOne, type CrashTries, type Listed, type Resource, type Rollout } from '@koala/provision';
import { advertisedGpus, GPU_PLUGINS, gpuPluginState, gpuWantsOf, runtimeRefused, type ClusterAccess, type GpuPlace, type GpuWant, type Reach } from '../infrastructure/index.js';

export class GpusCannotRun extends Error {
  constructor(readonly why: string) {
    super(why);
    this.name = 'GpusCannotRun';
  }
}

export interface GpuWatch extends GpuPlace {
  access: Pick<ClusterAccess, 'chartCluster'>;
  reach: Reach;
  note: (line: string) => void;
}

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

export async function untilGpusAdvertised(watch: GpuWatch, want: GpuWant): Promise<number> {
  const { machine } = watch;
  const plugin = GPU_PLUGINS[want.vendor];
  const tries: CrashTries = {};
  const { namespace } = plugin;
  const resources: Resource[] = [
    { kind: 'Node', path: '/api/v1/nodes' },
    { kind: 'DaemonSet', path: apiPath`/apis/apps/v1/namespaces/${namespace}/daemonsets`, fieldSelector: `metadata.name=${plugin.daemonSet}` },
    { kind: 'Pod', path: apiPath`/api/v1/namespaces/${namespace}/pods`, labelSelector: plugin.selector },
    { kind: 'Event', path: apiPath`/api/v1/namespaces/${namespace}/events`, fieldSelector: 'involvedObject.kind=Pod' },
  ];
  const cluster = watch.access.chartCluster(watch.reach);
  const previousLog = previousLogs(cluster);
  const workload = `daemonset/${plugin.daemonSet}`;
  let failed: string | undefined;
  const judge = (listed: Listed): Judged<number> | Promise<Judged<number>> => {
    const of = (kind: string) => listed.items.filter((item) => item.kind === kind);
    const refused = runtimeRefused({ items: of('Event') });
    const rollout: Rollout = refused ? { state: 'hopeless', reason: refused } : rolloutOfOne({ items: [...of('DaemonSet'), ...of('Pod')] }, workload, tries);
    const advertised = advertisedGpus({ items: of('Node') }, want.resource);
    const decide = (why: string): Judged<number> => {
      const state = gpuPluginState(want, advertised, rollout, watch, why, podsOfWorkload(listed.items, workload));
      if (state.state === 'ready') return { done: advertised };
      if (state.state === 'failed') {
        failed = state.reason;
        return { hopeless: state.reason };
      }
      return { waiting: state.reason };
    };
    if (rollout.state === 'done') return decide('');
    const why = podsWhy(listed.items, rollout.state === 'hopeless' ? rollout.reason : rollout.waiting, previousLog, workload);
    return typeof why === 'string' ? decide(why) : why.then(decide);
  };
  let advertised: number;
  try {
    advertised = await rolledOut(cluster, `the ${plugin.label} GPUs of ${machine} could not be watched`, resources, judge, watch.note);
  } catch (err) {
    if (!(err instanceof Hopeless)) throw err;
    throw new GpusCannotRun(failed ?? err.message);
  }
  watch.note(`${machine} advertises ${advertised} ${plugin.label} GPU${advertised === 1 ? '' : 's'} to the scheduler, as ${want.resource}`);
  return advertised;
}

export interface GpuReadying {
  access: Pick<ClusterAccess, 'apply' | 'chartCluster'>;
  reach: Reach;
  machine: string;
  note: (line: string) => void;
}

export async function readyGpus(readying: GpuReadying, gpus: readonly MachineGpu[]): Promise<void> {
  const { access, reach, machine, note } = readying;
  const wants = gpuWantsOf(gpus);
  if (!wants.length) {
    note(`${machine} reports no GPU pods can be given, so there is nothing to ready`);
    return;
  }
  for (const vendor of new Set(wants.map((want) => want.vendor))) {
    await access.apply(reach, await readFile(path.join(REPO, GPU_PLUGINS[vendor].manifest), 'utf8'));
  }
  const watch: GpuWatch = { access, reach, machine, note, again: `set ${machine} up again` };
  for (const want of wants) await untilGpusAdvertised(watch, want);
}
