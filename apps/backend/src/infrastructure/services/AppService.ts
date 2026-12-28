import { allowed, asPerson, BaseService, type Database, type DeploymentMetadata, listAt } from '../../platform/index.js';
import { ClusterService } from './ClusterService.js';
import { listingOf, namespaceOf, namespacesByName, type AppListing, type ClusterRead } from '../lib/app-namespace.js';
import { claimsByNamespace, type HeldClaim, type HeldClaims } from '../lib/app-volumes.js';

import { appWaitsFor, machinesOffline, type MachineWait } from '../lib/machine-waits.js';

export type ListedApp = DeploymentMetadata & { listing: AppListing; held?: HeldClaims | undefined; waitsFor?: MachineWait | undefined };
import { appSignIns, PALWORLD_SECRET, secretValues, type AppSignIn } from '../lib/app-sign-in.js';

export class AppService extends BaseService {
  private clusters: ClusterService;

  constructor(db: Database, clusters: ClusterService) {
    super(db);
    this.clusters = clusters;
  }

  async getById(id: string, userId: string) {
    const deployments = await this.db.infrastructure.getDeployments();
    const dep = deployments.find((d) => d.id === id);
    return dep && allowed(asPerson(userId), 'see', { kind: 'deployment', ownerId: dep.ownerId }) ? dep : undefined;
  }

  async getAll(userId: string): Promise<ListedApp[]> {
    const mine = (await this.db.infrastructure.getDeployments()).filter((dep) => allowed(asPerson(userId), 'see', { kind: 'deployment', ownerId: dep.ownerId }));
    const reads = new Map<string, ClusterRead>();
    await Promise.all([...new Set(mine.map((dep) => dep.clusterId))].map(async (clusterId) => {
      try {
        const listed = await this.clusters.access.kubectl(clusterId, ['get', 'namespaces,persistentvolumeclaims', '--all-namespaces', '-o', 'json']);
        reads.set(clusterId, { namespaces: new Set(namespacesByName(listed).keys()), claims: claimsByNamespace(listed) });
      } catch (err) {
        reads.set(clusterId, { unread: (err as Error).message });
      }
    }));
    const offline = machinesOffline(await this.db.infrastructure.getClusters());
    return mine.map((dep) => {
      const waitsFor = appWaitsFor(dep, offline);
      const read = reads.get(dep.clusterId)!;
      const held = 'unread' in read ? undefined : read.claims.get(namespaceOf(dep));
      return { ...dep, listing: listingOf(dep, read), ...(held ? { held } : {}), ...(waitsFor ? { waitsFor } : {}) };
    });
  }

  async disksOf(dep: DeploymentMetadata): Promise<HeldClaims> {
    const namespace = namespaceOf(dep);
    const listed = await this.clusters.access.kubectl(dep.clusterId, ['get', 'pvc', '-n', namespace, '-o', 'json']);
    return claimsByNamespace(listed).get(namespace) ?? new Map<string, HeldClaim>();
  }

  private async onItsCluster(id: string, userId: string): Promise<{ dep: DeploymentMetadata; namespace: string }> {
    const dep = await this.getById(id, userId);
    if (!dep) throw new Error('Deployment not found');
    return { dep, namespace: namespaceOf(dep) };
  }

  async listPods(id: string, userId: string) {
    const { dep, namespace } = await this.onItsCluster(id, userId);
    const output = await this.clusters.access.kubectl(dep.clusterId, ['get', 'pods', '-n', namespace, '-o', 'json']);
    return { pods: listAt(JSON.parse(output) as unknown, 'items'), namespace };
  }

  async signIns(id: string, userId: string): Promise<AppSignIn[] | undefined> {
    const dep = await this.getById(id, userId);
    if (!dep) return undefined;
    if (dep.appType !== 'palworld') return appSignIns(dep);
    const raw = await this.clusters.access.kubectl(dep.clusterId, ['get', 'secret', PALWORLD_SECRET, '-n', namespaceOf(dep), '-o', 'jsonpath={.data}', '--ignore-not-found']);
    return appSignIns(dep, secretValues(raw));
  }

  async getHelmStatus(id: string, userId: string) {
    const { dep, namespace } = await this.onItsCluster(id, userId);
    if (dep.strategy === 'native') return 'Native deployments do not use Helm. Use Diagnostics or Pod Inspector for status.';
    if (!dep.appType) throw new Error(`${dep.name} records no app type, so its Helm release cannot be named`);
    return this.clusters.access.helm(dep.clusterId, ['status', dep.appType, '-n', namespace]);
  }

  async getDiagnostics(id: string, userId: string) {
    const { dep, namespace } = await this.onItsCluster(id, userId);
    const pods = await this.clusters.access.kubectl(dep.clusterId, ['get', 'pods', '-n', namespace, '-o', 'wide']);
    const events = await this.clusters.access.kubectl(dep.clusterId, ['get', 'events', '-n', namespace, '--sort-by=.lastTimestamp', '-o', 'wide']);
    return `--- POD STATUS (Namespace: ${namespace}) ---\n${pods}\n\n--- RECENT EVENTS ---\n${events}`;
  }
}
