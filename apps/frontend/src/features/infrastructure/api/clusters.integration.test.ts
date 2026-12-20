import { describe, expect, expectTypeOf, it } from 'vitest'
import { getGpuStatus, listClusters } from './clusters'
import type { Cluster } from '../types/cluster'
import { startBackend } from '../../../test/backend/site'
import { clustersRoutes, infrastructureOf, type Infrastructure } from '../../../test/backend/infrastructure'
import type { Wire } from '../../../test/backend/wire'
import type { ClusterMetadata } from '../../../../../backend/src/platform/lib/types'
import { arrayWith, objectWith } from '../../../../../backend/src/platform/lib/test-matchers'

let infra: Infrastructure | undefined

const backend = await startBackend(async (site) => {
  infra = await infrastructureOf(site)
  site.api.use('/clusters', clustersRoutes(infra.clusters))
})

const owner = await backend.signIn()
const MACHINE = { id: 'machine-desk', name: 'desk', status: 'stopped' as const, ownerId: owner.id, machineId: 'desk' }
await backend.db.infrastructure.saveCluster(MACHINE)
await backend.db.infrastructure.saveCluster({ ...MACHINE, id: 'machine-theirs', name: 'theirs', machineId: 'theirs', ownerId: 'someone-else' })

expectTypeOf<Wire<ClusterMetadata>>().toExtend<Cluster>()

describe('clusters, as Infrastructure asks for them', () => {
  it('lists the person\'s own machine cluster and never another person\'s', async () => {
    const listed = await listClusters()
    expect(listed).toEqual(arrayWith([objectWith({ id: 'machine-desk', name: 'desk', machineId: 'desk', status: 'stopped' })]))
    expect(listed.map((cluster) => cluster.id)).not.toContain('machine-theirs')
  })

  it('reads no GPU status for a cluster the person cannot see, as null', async () => {
    expect(await getGpuStatus('machine-theirs')).toBeNull()
  })

  it('says why the GPUs of the person\'s own machine cannot be read while it is stopped, rather than showing none', async () => {
    await expect(getGpuStatus('machine-desk')).rejects.toMatchObject({ response: { data: { error: 'desk is stopped until something runs on it' } } })
  })
})
