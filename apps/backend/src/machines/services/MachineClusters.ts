import { ignore } from '@koala/engine-core/failures';
import { encryptValue, type ClusterMetadata, type Database, type LocalAgentDeviceMetadata, type SecretKey } from '../../platform/index.js';
import type { CacheOwner, GpuReport, MachineCapacity, MachineClusterResult } from '@koala/engine-core';
import { MACHINE_CLUSTER_CHANGED } from '@koala/engine-core/machine-join';
import { tellDeploymentChanged } from '../../infrastructure/index.js';
import { userRoom, type SocketLike } from '../../engine-host/temporal/stream-worker.js';
import { appsOn, backOnline, clusterCapacityOf, machineClusterId, newMachineCluster, type ReportedClusterState } from '../lib/machine-clusters.js';

export type GpuReportOf = Pick<ClusterMetadata, 'gpus' | 'gpuProblems' | 'gpusWithoutDriver'>;

export interface MachineClustersDeps {
  store: Pick<Database['infrastructure'], 'getClusters' | 'saveCluster' | 'patchCluster' | 'deleteCluster' | 'getDeployments' | 'markGoneFromCluster' | 'deleteDeploymentsOfCluster'>;
  accounts: Pick<Database['accounts'], 'forgetDefaultModels'>;
  dataKey: SecretKey;
  io: SocketLike;
  koalaMachineId?: string | undefined;
  now?: (() => Date) | undefined;
}

export class MachineClusters {
  private readonly turns = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: MachineClustersDeps) {}

  private inTurn<T>(deviceId: string, work: () => Promise<T>): Promise<T> {
    const next = (this.turns.get(deviceId) ?? Promise.resolve()).then(work, work);
    const settled = next.then(() => undefined, ignore('whoever asked for this turn hears its failure; the next turn only waits for it to end'));
    this.turns.set(deviceId, settled);
    void settled.then(() => { if (this.turns.get(deviceId) === settled) this.turns.delete(deviceId); });
    return next;
  }

  private tellOwner(cluster: Pick<ClusterMetadata, 'ownerId'>): void {
    if (cluster.ownerId) this.deps.io.to(userRoom(cluster.ownerId)).emit(MACHINE_CLUSTER_CHANGED);
  }

  offline(deviceId: string, connected: () => boolean): Promise<void> {
    return this.inTurn(deviceId, async () => {
      if (connected()) return;
      const cluster = await this.clusterOf(deviceId);
      if (!cluster || cluster.status === 'offline') return;
      await this.deps.store.patchCluster(cluster.id, { status: 'offline' });
      this.tellOwner(cluster);
    });
  }

  async noneConnected(connected: (deviceId: string) => boolean): Promise<void> {
    const away = (await this.deps.store.getClusters()).filter((cluster) => cluster.machineId && cluster.status !== 'offline' && !connected(cluster.machineId));
    await Promise.all(away.map((cluster) => this.offline(cluster.machineId!, () => connected(cluster.machineId!))));
  }

  private async clusterOf(deviceId: string): Promise<ClusterMetadata | undefined> {
    const id = machineClusterId(deviceId);
    return (await this.deps.store.getClusters()).find((cluster) => cluster.id === id);
  }

  reported(device: Pick<LocalAgentDeviceMetadata, 'id' | 'ownerId' | 'name' | 'meshIp'>, state: ReportedClusterState, gpus?: GpuReport, capacity?: MachineCapacity, cacheOwner?: CacheOwner): Promise<ClusterMetadata | undefined> {
    return this.inTurn(device.id, () => this.recordReport(device, state, gpus, capacity, cacheOwner));
  }

  private async recordReport(device: Pick<LocalAgentDeviceMetadata, 'id' | 'ownerId' | 'name' | 'meshIp'>, state: ReportedClusterState, gpus?: GpuReport, capacity?: MachineCapacity, cacheOwner?: CacheOwner): Promise<ClusterMetadata | undefined> {
    const cluster = await this.clusterOf(device.id);
    if (state === 'absent') {
      if (!cluster) return undefined;
      if (!appsOn(await this.deps.store.getDeployments(), cluster.id).length) {
        await this.deps.store.deleteCluster(cluster.id);
      } else if (cluster.status === 'offline') {
        await this.deps.store.patchCluster(cluster.id, { status: 'stopped' });
        this.tellOwner(cluster);
      }
      return undefined;
    }
    const reported: Partial<ClusterMetadata> = {
      ...(gpus ? { gpus: gpus.gpus, gpuProblems: gpus.problems, gpusWithoutDriver: gpus.withoutDriver } : {}),
      ...(capacity ? { capacity: clusterCapacityOf(capacity, gpus?.gpus ?? cluster?.gpus) } : {}),
      ...(cacheOwner ? { cacheOwner } : {}),
      ...(cluster?.status === 'offline' ? { status: backOnline(cluster, state) } : {}),
    };
    if (cluster) {
      if (!Object.keys(reported).length) return cluster;
      await this.deps.store.patchCluster(cluster.id, reported);
      if (reported.status) this.tellOwner(cluster);
      return { ...cluster, ...reported };
    }
    const made = { ...newMachineCluster(device, (this.deps.now ?? (() => new Date()))().toISOString()), ...reported };
    await this.deps.store.saveCluster(made);
    return made;
  }

  async started(clusterId: string, result: MachineClusterResult): Promise<void> {
    const cluster = (await this.deps.store.getClusters()).find((candidate) => candidate.id === clusterId);
    if (!cluster) throw new Error(`${clusterId} is not a machine's cluster this Koala knows`);
    if (result.state !== 'running') throw new Error(`${cluster.name}'s cluster answered ${result.state} when it was started`);
    await this.deps.store.patchCluster(clusterId, {
      status: 'healthy',
      meshIp: result.meshIp,
      kubeconfigEnc: encryptValue(result.kubeconfig, this.deps.dataKey),
      lastSyncedAt: (this.deps.now ?? (() => new Date()))().toISOString(),
    });
  }

  async stopped(clusterId: string): Promise<void> {
    const cluster = (await this.deps.store.getClusters()).find((candidate) => candidate.id === clusterId);
    if (!cluster) return;
    await this.deps.store.patchCluster(clusterId, { status: 'stopped' });
  }

  async gone(deploymentId: string): Promise<void> {
    await this.deps.store.markGoneFromCluster(deploymentId, (this.deps.now ?? (() => new Date()))().toISOString());
  }

  async idle(clusterId: string): Promise<boolean> {
    if (this.deps.koalaMachineId && clusterId === machineClusterId(this.deps.koalaMachineId)) return false;
    return appsOn(await this.deps.store.getDeployments(), clusterId).length === 0;
  }

  async gpuReports(): Promise<Map<string, GpuReportOf>> {
    return new Map((await this.deps.store.getClusters()).filter((cluster) => cluster.gpus || cluster.gpuProblems || cluster.gpusWithoutDriver).map((cluster) => [cluster.id, {
      ...(cluster.gpus ? { gpus: cluster.gpus } : {}),
      ...(cluster.gpuProblems ? { gpuProblems: cluster.gpuProblems } : {}),
      ...(cluster.gpusWithoutDriver ? { gpusWithoutDriver: cluster.gpusWithoutDriver } : {}),
    }]));
  }

  async forget(device: Pick<LocalAgentDeviceMetadata, 'id' | 'ownerId'>): Promise<void> {
    const cluster = await this.clusterOf(device.id);
    if (!cluster) return;
    const apps = appsOn(await this.deps.store.getDeployments(), cluster.id).map((app) => app.id);
    await this.deps.store.deleteDeploymentsOfCluster(cluster.id);
    await this.deps.accounts.forgetDefaultModels(apps);
    if (apps.length) tellDeploymentChanged(this.deps.io, device.ownerId);
    await this.deps.store.deleteCluster(cluster.id);
  }
}
