import { Server } from 'socket.io'
import type { Site } from './site'
import type { Database } from '../../../../backend/src/platform/lib/db-interface'
import { DATA_KEY } from './machines'
import { outsideThisTier, recordedTemporal, type RecordedTemporal } from './outside'
import { AppService } from '../../../../backend/src/infrastructure/services/AppService'
import { ClusterService } from '../../../../backend/src/infrastructure/services/ClusterService'
import { BuilderService } from '../../../../backend/src/infrastructure/services/BuilderService'
import { TemporalBridge } from '../../../../backend/src/infrastructure/services/TemporalBridge'
import type { InfrastructureService } from '../../../../backend/src/infrastructure/services/InfrastructureService'
import { MonitoringService } from '../../../../backend/src/monitoring/services/MonitoringService'
import { testClusterAccess } from '../../../../backend/src/infrastructure/testing/cluster-access'
import { testDataDir } from '../../../../backend/src/platform/testing/data-dir'
import type { ToolCallParsers } from '../../../../backend/src/models/services/ToolCallParsers'
import { clustersRouter } from '../../../../backend/src/infrastructure/routes/clusters'
import type { ClusterProxyService } from '../../../../backend/src/infrastructure/services/ClusterProxyService'
import type { GiteaService } from '../../../../backend/src/projects/services/GiteaService'
import type { InfisicalService } from '../../../../backend/src/infrastructure/services/InfisicalService'

export interface Infrastructure {
  host: InfrastructureService
  clusters: ClusterService
  apps: AppService
  bridge: TemporalBridge
  temporal: RecordedTemporal
  monitoring: MonitoringService
  io: Server
}

export async function infrastructureOf({ db }: Site, koalaMachineId?: string, instanceOwnerId?: string, toolCalling?: ToolCallParsers): Promise<Infrastructure> {
  const host = outsideThisTier<InfrastructureService>('the host\'s kubectl and helm')
  const clusters = new ClusterService(db, testClusterAccess(db, { dataKey: DATA_KEY, koalaMachineId }), { instanceOwnerId })
  const apps = new AppService(db, host, clusters, new BuilderService(db, host))
  const temporal = recordedTemporal()
  const bridge = new TemporalBridge(db, testDataDir(), undefined, DATA_KEY, clusters, { connect: async () => temporal.client, toolCalling })
  await bridge.start()
  return { host, clusters, apps, bridge, temporal, monitoring: monitoringOver(db, clusters), io: new Server() }
}

export function monitoringOver(db: Database, clusters: ClusterService): MonitoringService {
  const reach = (what: string) => async (): Promise<never> => { throw new Error(`${what} reaches a cluster, which the integration tier never does`) }
  return new MonitoringService({
    store: db,
    ownCluster: () => clusters.ownCluster(),
    ownClusterId: () => clusters.ownClusterId(),
    prometheus: reach('Prometheus'),
    kubectl: reach('kubectl'),
    apply: reach('kubectl apply'),
    helm: reach('helm'),
    rootAlerts: false,
    now: () => MONITORED_AT,
  })
}

const MONITORED_AT = new Date('2026-11-06T00:00:00Z')

export const clustersRoutes = (clusters: ClusterService) => clustersRouter({
  clusterService: clusters,
  clusterProxyService: outsideThisTier<ClusterProxyService>('the cluster dashboard proxy'),
  giteaService: outsideThisTier<GiteaService>('Gitea'),
  infisicalService: outsideThisTier<InfisicalService>('Infisical'),
  access: clusters.access,
})
