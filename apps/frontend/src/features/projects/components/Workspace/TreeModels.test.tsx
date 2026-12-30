import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TreeModels } from './TreeModels'
import * as groveApi from '../../api/grove'
import * as modelsApi from '../../../models/api'
import * as credentialsApi from '../../../infrastructure/api/credentials'
import * as clustersApi from '../../../infrastructure/api/clusters'
import * as localAgentsApi from '../../../machines/api'
import { machineChoiceLabel } from '../../../machines/lib/machine-rows'
import { unreadOf } from '../../../../shared/lib/unread'
import type { ModelProvider } from '../../../models/api'

vi.mock('../../api/grove', async (orig) => ({
  ...(await orig<typeof groveApi>()),
  getTreeModels: vi.fn(),
  setTreeModel: vi.fn(),
}))
vi.mock('../../../models/api', async (orig) => ({
  ...(await orig<typeof modelsApi>()),
  listModels: vi.fn(),
}))
vi.mock('../../../infrastructure/api/credentials', async (orig) => ({
  ...(await orig<typeof credentialsApi>()),
  listLlmProviders: vi.fn(async () => []),
}))
vi.mock('../../../infrastructure/api/clusters', async (orig) => ({
  ...(await orig<typeof clustersApi>()),
  listClusters: vi.fn(async () => [{ id: 'c1', name: 'koala' }]),
}))

const desk = [{
  id: 'd1', name: 'desk', rootDir: '/home/me/koala', createdAt: 't', online: true, manualAgents: [],
  agents: [{ id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found' }],
}] as unknown as localAgentsApi.LocalAgentDevice[]

const machines = vi.hoisted(() => ({ read: undefined as unknown as { data: unknown; isError: boolean; error: unknown; dataUpdatedAt: number; refetch: () => Promise<unknown> } }))

vi.mock('../../../machines/api', async (orig) => ({
  ...(await orig<typeof localAgentsApi>()),
  useLocalAgentDevices: vi.fn(() => ({ data: desk })),
  useMachineChoiceLabel: vi.fn((id: string | null | undefined) => ({ label: machines.read.data ? machineChoiceLabel(id, desk) : undefined, unread: id?.startsWith('machine:') ? unreadOf({ machines: machines.read }) : undefined })),
}))

const tabby = { id: 'tabby', name: 'Tabbyapi-Production', source: 'deployment', kind: 'tabbyapi', model: 'Qwen3.8-27B', clusterId: 'c1', contextTokens: 32_000 } as ModelProvider
const vllm = { id: 'vllm', name: 'Vllm-Coder', source: 'deployment', kind: 'vllm', model: 'Coder-32B', clusterId: 'c1', contextTokens: 64_000 } as ModelProvider

const executor: groveApi.TreeModelRow = { agent: 'executor', name: 'Executor', describe: 'Does the tasks', own: { modelId: 'tabby' } }
const judge: groveApi.TreeModelRow = { agent: 'leaf-judge', name: 'Leaf judge', own: { modelId: 'tabby' } }
const planner: groveApi.TreeModelRow = { agent: 'planner', name: 'Planner', own: { machine: 'machine:desk:gemini' } }

const renderIt = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <TreeModels treeId="t1" />
  </QueryClientProvider>,
)

describe('the models a tree works with', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(modelsApi.listModels).mockResolvedValue([tabby, vllm])
    machines.read = { data: desk, isError: false, error: null, dataUpdatedAt: 1, refetch: vi.fn(async () => undefined) }
  })

  it('keeps naming the machine an agent was put on when the machines could not be refreshed, and says since when', async () => {
    machines.read = { data: desk, isError: true, error: new Error('Request failed with status code 500'), dataUpdatedAt: Date.now(), refetch: vi.fn(async () => undefined) }
    vi.mocked(groveApi.getTreeModels).mockResolvedValue([{ ...executor, chosen: { modelId: 'machine:d1:antigravity' } }])
    renderIt()
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Koala has not been able to refresh its machines since .+: Request failed with status code 500/)
    expect(screen.getByText('chosen for this tree')).toBeInTheDocument()
  })

  it('says it could not read the machines rather than that the machine an agent was put on is gone', async () => {
    const refetch = vi.fn(async () => undefined)
    machines.read = { data: undefined, isError: true, error: new Error('Request failed with status code 500'), dataUpdatedAt: 0, refetch }
    vi.mocked(groveApi.getTreeModels).mockResolvedValue([{ ...executor, chosen: { modelId: 'machine:d1:antigravity' } }, { ...judge, chosen: { modelId: 'machine:gone:antigravity', gone: true } }])
    renderIt()
    const notices = await screen.findAllByRole('alert')
    expect(notices).toHaveLength(2)
    for (const notice of notices) expect(notice).toHaveTextContent('Koala could not read its machines: Request failed with status code 500')
    expect(screen.queryByText(/a machine that is gone/)).toBeNull()
    expect(screen.queryByText(/no longer among your models/)).toBeNull()
    fireEvent.click(within(notices[0]!).getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalled()
  })

  it.each([
    ['agents\' models', () => vi.mocked(groveApi.getTreeModels).mockRejectedValueOnce(new Error('Request failed with status code 500'))],
    ['models', () => vi.mocked(modelsApi.listModels).mockRejectedValueOnce(new Error('Request failed with status code 500'))],
  ] as const)('says it could not read its %s rather than naming each by its id, and names them once it answers again', async (what, fail) => {
    vi.mocked(groveApi.getTreeModels).mockResolvedValue([executor, judge])
    fail()
    renderIt()
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent(`Koala could not read its ${what}: Request failed with status code 500`)
    expect(screen.queryByText('Its own: tabby')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findAllByText('Its own: [TabbyAPI] Qwen3.8-27B · Tabbyapi-Production')).toHaveLength(2)
  })

  it('shows what each agent uses on its own, and keeps a choice for one agent', async () => {
    vi.mocked(groveApi.getTreeModels).mockResolvedValue([executor, judge, planner])
    vi.mocked(groveApi.setTreeModel).mockResolvedValue([executor, { ...judge, chosen: { modelId: 'vllm' } }, planner])
    renderIt()

    expect(await screen.findAllByText('Its own: [TabbyAPI] Qwen3.8-27B · Tabbyapi-Production')).toHaveLength(2)
    expect(screen.getByText('Always runs on its machine (set on Agents)')).toBeInTheDocument()
    expect(screen.getAllByText('Change')).toHaveLength(2)

    fireEvent.click(screen.getAllByText('Change')[1]!)
    fireEvent.click(await screen.findByLabelText('Expand vLLM'))
    fireEvent.click(await screen.findByText(/Coder-32B/))
    await waitFor(() => expect(groveApi.setTreeModel).toHaveBeenCalledWith('t1', 'leaf-judge', 'vllm'))
    expect(await screen.findByText('chosen for this tree')).toBeInTheDocument()
  })

  it('puts an agent back on its own, and says when a chosen model is gone', async () => {
    vi.mocked(groveApi.getTreeModels).mockResolvedValue([{ ...executor, chosen: { modelId: 'old', gone: true } }])
    vi.mocked(groveApi.setTreeModel).mockResolvedValue([executor])
    renderIt()

    expect(await screen.findByText(/old is no longer among your models/)).toBeInTheDocument()
    fireEvent.click(screen.getByText('Change'))
    fireEvent.click(await screen.findByText('Its own: [TabbyAPI] Qwen3.8-27B · Tabbyapi-Production'))
    await waitFor(() => expect(groveApi.setTreeModel).toHaveBeenCalledWith('t1', 'executor', null))
  })

  it('offers the agents on your machines to an agent whose procedure hands work to one, and names the machine once chosen', async () => {
    const judgeNoMachine = { ...judge, noMachine: true as const }
    vi.mocked(groveApi.getTreeModels).mockResolvedValue([executor, judgeNoMachine])
    vi.mocked(groveApi.setTreeModel).mockResolvedValue([{ ...executor, chosen: { modelId: 'machine:d1:antigravity' } }, judgeNoMachine])
    renderIt()

    fireEvent.click((await screen.findAllByText('Change'))[0]!)
    fireEvent.click(await screen.findByLabelText('Expand desk'))
    fireEvent.click(screen.getByTitle('Antigravity answers on desk, with its own tools'))
    await waitFor(() => expect(groveApi.setTreeModel).toHaveBeenCalledWith('t1', 'executor', 'machine:d1:antigravity'))
    expect(await screen.findByText('Antigravity · desk')).toBeInTheDocument()

    fireEvent.click(screen.getAllByText('Change')[1]!)
    expect(screen.queryByLabelText('Expand desk')).toBeNull()
    expect(screen.getByText(/Leaf judge's procedure has no way to hand its work to a machine/)).toBeInTheDocument()
  })

  it.each([['one agent', 'Change'], ['every agent', 'Choose']])('leads from choosing for %s to Connections for a provider with no key yet, and to Machines', async (_, open) => {
    vi.mocked(credentialsApi.listLlmProviders).mockResolvedValue([{ provider: 'groq', key: 'groq', label: 'Groq', needs: 'an API key', modelCount: 0, hasKey: false }] as never)
    vi.mocked(groveApi.getTreeModels).mockResolvedValue([executor, judge])
    window.history.replaceState(null, '', '#/projects')
    renderIt()
    fireEvent.click((await screen.findAllByRole('button', { name: open }))[0]!)
    fireEvent.click(await screen.findByTitle(/^Set up Groq/))
    expect(window.location.hash).toBe('#/settings/connections')
    fireEvent.click(screen.getByRole('button', { name: 'manage' }))
    expect(window.location.hash).toBe('#/machines')
  })
})
