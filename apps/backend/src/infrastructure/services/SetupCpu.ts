import { cpuLimitOf, setupShare, type SetupShare } from '../lib/setup-share.js';
import type { ClusterAccess, Target } from './ClusterAccess.js';

export const SETUP_WORKER = 'worker-cluster';

export interface SetupCpuDeps {
  access: Pick<ClusterAccess, 'kubectl'>;
  target: Target;
  namespace: string;
  appsRunning(): Promise<number>;
  freeCpu(): Promise<{ freeCores: number; measuredSeconds: number }>;
}

interface WorkerPod { metadata: { name: string; deletionTimestamp?: string }; spec: { nodeName?: string } }

export class SetupCpu {
  constructor(private readonly deps: SetupCpuDeps) {}

  async cap(): Promise<SetupShare> {
    const appsRunning = await this.deps.appsRunning();
    const share = setupShare(appsRunning === 0 ? { appsRunning, measuredSeconds: 0, freeCores: 0 } : { appsRunning, ...await this.deps.freeCpu() });
    if (share.capped) {
      const limit = cpuLimitOf(share.cores);
      await this.resize(async () => limit);
    }
    return share;
  }

  async lift(): Promise<void> {
    await this.resize(async (pod) => {
      if (!pod.spec.nodeName) throw new Error(`the cluster worker ${pod.metadata.name} is on no node yet, so the machine it would get back is not known`);
      const node = JSON.parse(await this.kubectl(['get', 'node', pod.spec.nodeName, '-o', 'json'])) as { status: { allocatable: { cpu: string } } };
      return node.status.allocatable.cpu;
    });
  }

  private kubectl(args: readonly string[]): Promise<string> {
    return this.deps.access.kubectl(this.deps.target, args);
  }

  private async resize(limitOf: (pod: WorkerPod) => Promise<string>): Promise<void> {
    const pods = JSON.parse(await this.kubectl(['get', 'pods', '-n', this.deps.namespace, '-l', `app.kubernetes.io/component=${SETUP_WORKER}`, '-o', 'json'])) as { items: WorkerPod[] };
    const workers = pods.items.filter((pod) => !pod.metadata.deletionTimestamp);
    if (workers.length === 0) throw new Error(`no cluster worker runs in ${this.deps.namespace}`);
    for (const pod of workers) {
      const limit = await limitOf(pod);
      await this.kubectl(['patch', 'pod', pod.metadata.name, '-n', this.deps.namespace, '--subresource', 'resize', '--type', 'strategic', '-p', JSON.stringify({ spec: { containers: [{ name: SETUP_WORKER, resources: { limits: { cpu: limit } } }] } })]);
      await this.kubectl(['wait', `pod/${pod.metadata.name}`, '-n', this.deps.namespace, `--for=jsonpath={.status.containerStatuses[?(@.name=="${SETUP_WORKER}")].resources.limits.cpu}=${limit}`, '--timeout=720h']);
    }
  }
}
