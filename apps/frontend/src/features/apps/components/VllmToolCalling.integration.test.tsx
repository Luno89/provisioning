import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { http, interceptHttp, passthrough } from '@koala/engine-core/testing/http'
import { huggingFaceServing, QWEN3_8_27B_MXFP4, servedAs } from '../../../../../backend/src/infrastructure/testing/hugging-face-models'
import { toolCallParsersOn } from '../../../test/backend/tool-calling'
import { startBackend } from '../../../test/backend/site'
import { toolCallParsersRouter } from '../../../../../backend/src/models/routes/tool-call-parsers'
import { deploymentsRouter } from '../../../../../backend/src/infrastructure/routes/deployments'
import { AppNew } from './AppNew'
import { infrastructureOf } from '../../../test/backend/infrastructure'
import { outsideThisTier } from '../../../test/backend/outside'
import type { AppExposureService } from '../../../../../backend/src/infrastructure/services/AppExposureService'
import type { Cluster } from '../../infrastructure'

interceptHttp(...huggingFaceServing(servedAs(QWEN3_8_27B_MXFP4, 'Qwen/Qwen3.6-27B')), http.all(/^http:\/\/127\.0\.0\.1:\d+\//, () => passthrough()))

const backend = await startBackend(async (site) => {
  const { parsers } = await toolCallParsersOn(site, { 'Qwen/Qwen3.6-27B': { fixture: 'Qwen/Qwen3.6-27B' } })
  site.api.use('/tool-call-parsers', toolCallParsersRouter({ parsers }))
  const infra = await infrastructureOf(site, undefined, undefined, parsers)
  site.api.use('/deployments', deploymentsRouter({
    db: site.db,
    appService: infra.apps,
    clusterService: infra.clusters,
    appExposureService: outsideThisTier<AppExposureService>('app exposure, which writes the edge\'s routes'),
    temporalBridge: infra.bridge,
    toolCalling: parsers,
  }))
})
const owner = await backend.signIn()
await backend.db.infrastructure.saveCluster({ id: 'rig', name: 'rig', status: 'healthy', ownerId: owner.id, machineId: 'rig', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 1, runtime: true }] })

const rig: Cluster[] = [{ id: 'rig', name: 'rig', machineId: 'rig', status: 'healthy', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, count: 1, runtime: true }] }]

describe('the deploy wizard\'s tool calling, against the real catalogue and tool call parser routes', () => {
  it('chooses the parser from the chat template of the model typed, and offers every parser Koala knows to pick another', async () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AppNew appType="vllm" clusters={rig} deployments={[]} onBack={() => undefined} onDeploy={() => undefined} /></QueryClientProvider>)
    const user = userEvent.setup()
    expect(await screen.findByRole('heading', { level: 1, name: 'Set up vLLM' })).toBeTruthy()
    await user.selectOptions(screen.getByLabelText(/target cluster/i), 'rig')
    for (let step = 0; step < 3; step++) await user.click(screen.getByRole('button', { name: /^Next/ }))
    await user.type(screen.getByLabelText(/^HuggingFace Model ID/), 'Qwen/Qwen3.6-27B')
    const parser = screen.getByLabelText(/^Tool Call Parser/)
    expect(await within(parser).findByRole('option', { name: 'Chosen from its chat template: qwen3_coder' })).toBeTruthy()
    expect(within(parser).getByRole('option', { name: 'qwen3_coder — Qwen 3.5, 3.6' })).toBeTruthy()
    expect(within(parser).getAllByRole('option')).toHaveLength(55)
  })
})
