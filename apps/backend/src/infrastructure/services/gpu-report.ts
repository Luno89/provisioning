import type { MachineGpu } from '@koala/engine-core';
import type { ClusterMetadata } from '../../platform/index.js';
import type { InfrastructureStore } from '../store.js';

export interface ReportedGpus {
  name: string;
  gpus: MachineGpu[];
}

const reportOf = (cluster: ClusterMetadata | undefined, clusterId: string): ReportedGpus | undefined =>
  (cluster?.id === clusterId && cluster.gpus ? { name: cluster.name, gpus: cluster.gpus } : undefined);

export async function reportedGpus(store: Pick<InfrastructureStore, 'getClusters' | 'watchClusters'>, clusterId: string, stop: AbortSignal, say: (line: string) => void = () => undefined): Promise<ReportedGpus> {
  let reported!: (report: ReportedGpus) => void;
  let stopped!: (reason: unknown) => void;
  const heard = new Promise<ReportedGpus>((resolve, reject) => { reported = resolve; stopped = reject; });
  const onStop = () => stopped(stop.reason);
  stop.addEventListener('abort', onStop, { once: true });
  if (stop.aborted) onStop();
  const watching = store.watchClusters((cluster) => {
    const report = reportOf(cluster, clusterId);
    if (report) reported(report);
  });
  try {
    await Promise.race([watching.ready, heard]);
    const now = reportOf((await store.getClusters()).find((cluster) => cluster.id === clusterId), clusterId);
    if (now) return now;
    say(`waiting for ${clusterId} to report its GPUs`);
    return await heard;
  } finally {
    stop.removeEventListener('abort', onStop);
    await watching.close();
  }
}
