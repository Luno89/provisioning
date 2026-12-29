import type { Router } from 'express'
import type { Site } from './site'
import type { ProjectsSide } from './projects'
import type { ChecksSide } from './checks'
import { outsideThisTier } from './outside'
import { monitoringOver } from './infrastructure'
import { wireRunning, workFailuresFor } from '../../../../backend/src/infrastructure/wiring/running'
import { wireHome } from '../../../../backend/src/home/wiring/home'
import { provisioningRouter } from '../../../../backend/src/infrastructure/routes/provisioning'
import { NO_CLUSTER_OF_ITS_OWN } from '../../../../backend/src/infrastructure/services/SetUpPieces'
import type { ClusterService } from '../../../../backend/src/infrastructure/services/ClusterService'
import type { TemporalBridge } from '../../../../backend/src/infrastructure/services/TemporalBridge'
import type { RunningService } from '../../../../backend/src/infrastructure/services/RunningService'
import { monitoringRouter } from '../../../../backend/src/monitoring/routes/monitoring'
import type { MonitoringService } from '../../../../backend/src/monitoring/services/MonitoringService'
import { MemoryKeeperService } from '../../../../backend/src/memory/services/MemoryKeeperService'
import { MetricsService } from '../../../../backend/src/platform/services/MetricsService'
import { TalkService } from '../../../../backend/src/projects/services/TalkService'
import { runningRecordsOf } from '../../../../backend/src/engine/wiring/running-records'

export interface RunningParts {
  bridge: TemporalBridge
  clusters: ClusterService
  side: ProjectsSide
  checks: ChecksSide
}

export interface RunningSide {
  running: RunningService
  monitoring: MonitoringService
}

const API = '/api'

export const underApi = (api: Router) => ({
  use: (path: string, router: Router) => {
    if (!path.startsWith(`${API}/`)) throw new Error(`${path} is not under ${API}, where the integration tier's backend serves`)
    return api.use(path.slice(API.length), router)
  },
})

export function runningOf(site: Site, parts: RunningParts): RunningSide {
  const { db } = site
  const monitoring = monitoringOver(db, parts.clusters)
  site.api.use('/monitoring', monitoringRouter({ monitoring }))
  const modelMissing = (ownerId: string) => parts.side.models.missing(ownerId)
  const records = runningRecordsOf({ db, checks: () => parts.checks.level2, agents: parts.side.agents })
  const { running, infrastructure } = wireRunning({
    tenant: underApi(site.api),
    db,
    temporalBridge: parts.bridge,
    monitoring,
    workFailures: workFailuresFor({ db, temporalBridge: parts.bridge, metrics: new MetricsService({ role: 'instance' }), records }),
    records,
    checks: parts.checks.level2,
    trees: parts.side.groveRuns,
    runs: parts.side.runs,
    bench: { service: parts.checks.bench },
    keeper: new MemoryKeeperService(outsideThisTier<ConstructorParameters<typeof MemoryKeeperService>[0]>('the memory keeper\'s runs', { store: db, modelMissing })),
    access: parts.clusters.access,
  })
  wireHome({ tenant: underApi(site.api), db, io: site.io, attention: infrastructure, talk: new TalkService({ db }) })
  site.api.use('/infrastructure/provisioning', provisioningRouter({ provisioning: { off: NO_CLUSTER_OF_ITS_OWN } }))
  return { running, monitoring }
}
