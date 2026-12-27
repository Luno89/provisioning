import { allowed, asPerson, BaseService, type Database, type DeploymentMetadata, listAt } from '../../platform/index.js';
import { InfrastructureService } from './InfrastructureService.js';
import { ClusterService } from './ClusterService.js';
import { BuilderService } from './BuilderService.js';
import { StorageAdapter } from './StorageAdapter.js';
import { tellDeploymentChanged } from './deployment-told.js';
import { appServiceType, placedOnPool } from '../lib/cluster-places.js';
import { AppStackUnknown, appStackName, appStackOf } from '../lib/deployment-id.js';
import { standInGone } from '../lib/exposed-ingress.js';
import { listingOf, namespaceOf, namespacesByName, type AppListing, type ClusterRead } from '../lib/app-namespace.js';
import { claimsByNamespace, sizesToApply, volumesMade, type HeldClaim, type HeldClaims } from '../lib/app-volumes.js';

import { appWaitsFor, machinesOffline, type MachineWait } from '../lib/machine-waits.js';

export type ListedApp = DeploymentMetadata & { listing: AppListing; held?: HeldClaims | undefined; waitsFor?: MachineWait | undefined };
import { appSignIns, PALWORLD_SECRET, secretValues, type AppSignIn } from '../lib/app-sign-in.js';
import { Server as SocketServer } from 'socket.io';

export class AppService extends BaseService {
  private infra: InfrastructureService;
  private clusters: ClusterService;
  private builder: BuilderService;

  constructor(db: Database, infra: InfrastructureService, clusters: ClusterService, builder: BuilderService) {
    super(db);
    this.infra = infra;
    this.clusters = clusters;
    this.builder = builder;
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

  async updateModules(id: string, modules: string[], userId: string, io: SocketServer) {
    const dep = await this.getById(id, userId);
    if (!dep) throw new Error('Deployment not found');
    const cluster = await this.clusters.getById(dep.clusterId, asPerson(userId));
    if (!cluster) throw new Error('Cluster not found');

    const stack = appStackOf(dep, cluster);
    const { appType, webRepo, webTag, dbRepo, dbTag } = dep;
    if (!appType || !webRepo || !webTag || !dbRepo || !dbTag) throw new AppStackUnknown(`${dep.name} records no image to build its modules on, so they cannot be added`);

    const updatedMetadata = { ...dep, modules, status: 'deploying' as const };
    await this.db.infrastructure.saveDeployment(updatedMetadata);
    tellDeploymentChanged(io, dep.ownerId);

    const sanitizedName = namespaceOf(dep);
    const logFile = this.infra.getLogPath(`${dep.name}-update-modules`);

    (async () => {
        try {
          const baseImage = `${webRepo}:${webTag}`;
          const customTag = await this.builder.buildCustomImage(baseImage, modules, appType, { io, resourceId: id, logFile });
          
          const physicalName = cluster.name;
          const kubeconfigPath = await this.clusters.access.kubeconfigOf(cluster.id);
          const storageEnv = StorageAdapter.getStorageEnv(appType, dep.strategy, sizesToApply(volumesMade(dep, undefined), await this.disksOf(dep), dep.storage ?? {}));
          const env: Record<string, string> = {
            STACK_TYPE: 'app',
            CLUSTER_NAME: physicalName,
            DEPLOYMENT_STRATEGY: dep.strategy,
            DEPLOYMENT_NAME: sanitizedName,
            DEPLOYMENT_ID: stack.deploymentId,
            KUBECONFIG: kubeconfigPath,
            KUBECONFIG_CONTEXT: '',
            APP_SERVICE_TYPE: appServiceType(placedOnPool(Boolean(this.clusters.access.here.poolName), await this.clusters.access.reach(cluster.id))),
            APP_TYPE: appType,
            WEB_IMAGE_REPO: customTag.split(':')[0] || '',
            WEB_IMAGE_TAG: customTag.split(':')[1] || '',
            DB_IMAGE_REPO: dbRepo,
            DB_IMAGE_TAG: dbTag,
            VPN_ENABLED: dep.vpnEnabled ? 'true' : 'false',
            VPN_PROTOCOL: dep.vpnProtocol || 'wireguard',
            VPN_CONFIG: dep.vpnConfig || '',
            VPN_DEDICATED_IP: dep.vpnDedicatedIp || '',
            ODOO_IMAGE_REPO: customTag.split(':')[0] || '',
            ODOO_IMAGE_TAG: customTag.split(':')[1] || '',
            POSTGRES_IMAGE_REPO: dbRepo,
            POSTGRES_IMAGE_TAG: dbTag,
            ...storageEnv
          };
  
          await this.clusters.access.kubectl(cluster.id, standInGone(sanitizedName));
          await this.infra.deploy(appStackName(physicalName, stack.deploymentId), { logFile, io, resourceId: id, env });
          await this.db.infrastructure.saveDeployment({ ...updatedMetadata, status: 'running' });
          tellDeploymentChanged(io, dep.ownerId);
        } catch (err) {
          this.logger.error(`Module update failed: ${(err as Error).message}`);
          await this.db.infrastructure.saveDeployment({ ...updatedMetadata, status: 'failed' });
          tellDeploymentChanged(io, dep.ownerId);
        }
      })().catch((err: unknown) => this.logger.error(`Unhandled error during module update: ${(err as Error).message}`));

      return updatedMetadata;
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
