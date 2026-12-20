import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { DefaultModelPicker } from './DefaultModelPicker'
import { ModelConfigDrawer } from './ModelConfigDrawer'
import ModelSelector from './ModelSelector/ModelSelector'
import { MachineChoices } from '../../machines'
import * as modelsApi from '../api'
import { api as clientApi } from '../../../api/client'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get'))
vi.mock('../api', async (orig) => ({
  ...(await orig<typeof modelsApi>()),
  listModels: vi.fn(),
  useDefaultModel: vi.fn(),
}))
vi.mock('../../infrastructure/api/credentials', async (orig) => ({
  ...(await orig<typeof import('../../infrastructure/api/credentials')>()),
  listLlmProviders: vi.fn(async () => []),
}))
vi.mock('../../infrastructure/api/clusters', async (orig) => ({
  ...(await orig<typeof import('../../infrastructure/api/clusters')>()),
  listClusters: vi.fn(async () => []),
}))

const failure = new Error('Request failed with status code 500')
const desk = [{
  id: 'd1', name: 'desk', rootDir: '/home/me/koala', createdAt: 't', online: true, manualAgents: [], agentSignIns: {},
  agents: [{ id: 'claude-code', title: 'Claude Code', state: 'ready', source: 'found' }],
}]
const onDesk = 'machine:d1:claude-code'

const renderIt = (ui: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>,
)

const devicesFailOnce = () => {
  let failed = false
  vi.mocked(clientApi.get).mockImplementation((url: string) => {
    if (url !== '/mesh/local-agents') return Promise.reject(new Error(`nothing answers ${url}`))
    if (!failed) { failed = true; return Promise.reject(failure) }
    return Promise.resolve({ data: desk })
  })
}

const saysUnreadThenNames = async (label: RegExp) => {
  const notices = await screen.findAllByRole('alert')
  expect(notices[0]).toHaveTextContent('Koala could not read its machines: Request failed with status code 500')
  expect(screen.queryByText(/a machine that is gone/)).toBeNull()
  fireEvent.click(within(notices[0]!).getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText(label)).toBeInTheDocument()
  expect(screen.queryByRole('alert')).toBeNull()
}

describe('a model choice on a machine when Koala cannot read the machines', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(modelsApi.listModels).mockResolvedValue([])
    vi.mocked(modelsApi.useDefaultModel).mockReturnValue({ data: { defaultModelId: onDesk, globalModelOverride: false } } as never)
    devicesFailOnce()
  })

  it('the default model says it could not read the machines rather than that its machine is gone', async () => {
    renderIt(<DefaultModelPicker />)
    await saysUnreadThenNames(/^Claude Code · desk$/)
  })

  it('a chat\'s model says it could not read the machines rather than that its machine is gone', async () => {
    renderIt(<ModelConfigDrawer isOpen onClose={() => undefined} selectedModelId={onDesk} runsOnId={onDesk} cannotRun={undefined} onSelectModel={() => undefined} reach="chat" onReach={() => undefined} />)
    await saysUnreadThenNames(/^Claude Code · desk/)
  })

  it('a model selector says it could not read the machines rather than that its machine is gone', async () => {
    renderIt(<ModelSelector value={onDesk} onChange={() => undefined} />)
    await saysUnreadThenNames(/^Claude Code · desk$/)
  })
})

describe('the machines offered beside the models', () => {
  it('say Koala could not read them rather than offering none, and are offered once Try again reads them', async () => {
    devicesFailOnce()
    renderIt(<MachineChoices selectedId={null} onSelect={() => undefined} />)
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its machines: Request failed with status code 500')
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByLabelText('Expand desk')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
