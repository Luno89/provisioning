import { getModelRateLimiterSnapshot } from '@koala/agent-engine'
import type { Site } from './site'
import { DATA_KEY, type Machines } from './machines'
import { clustersRoutes, infrastructureOf } from './infrastructure'
import { modelsRouter } from '../../../../backend/src/models/routes/models'
import { llmCredentialsRouter } from '../../../../backend/src/models/routes/llm-credentials'
import { localAgentsRouter } from '../../../../backend/src/machines/routes/local-agents'
import { ModelService } from '../../../../backend/src/models/services/ModelService'
import { CredentialService } from '../../../../backend/src/infrastructure/services/CredentialService'
import type { AppService } from '../../../../backend/src/infrastructure/services/AppService'

export function mountModels(site: Site, side: Machines): void {
  const deployments = { getAll: async (owner: string) => (await site.db.infrastructure.getDeployments()).filter((deployment) => deployment.ownerId === owner) } as unknown as AppService
  const unreached = {} as never
  site.api.use('/models', modelsRouter({
    modelService: new ModelService(site.db, deployments, unreached, unreached, { read: async () => undefined }, DATA_KEY),
    db: site.db,
    credentialService: new CredentialService(site.db, DATA_KEY),
    machines: side.machines,
    rateLimits: getModelRateLimiterSnapshot,
  }))
}

export function mountModelsAndMachines(site: Site, side: Machines): void {
  mountModels(site, side)
  site.api.use('/mesh/local-agents', localAgentsRouter({ machines: side.machines }))
}

export async function mountModelPicker(site: Site, side: Machines): Promise<void> {
  mountModelsAndMachines(site, side)
  site.api.use('/credentials', llmCredentialsRouter({ db: site.db, dataKey: DATA_KEY, endpointRules: {}, credentialService: new CredentialService(site.db, DATA_KEY), publicUrl: site.origin, appUrl: site.origin, modelsChanged: () => undefined }))
  site.api.use('/clusters', clustersRoutes((await infrastructureOf(site)).clusters))
}
