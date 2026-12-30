import type { ReactNode } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render as rtlRender, screen, fireEvent, within, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import RunPanel from './RunPanel'
import AgentTryIt from './AgentTryIt'
import PublishGroup from './PublishGroup'
import AuthoredExtension from './AuthoredExtension'
import { starterProcedure } from '../../lib/procedure-drafts'
import * as engineApi from '../../api/engine'
import * as turnsApi from '../../api/turns'
import * as agentsApi from '../../api/agents'
import * as toolsApi from '../../api/engineTools'
import * as proceduresApi from '../../api/procedures'

vi.mock('../../api/engine', async (orig) => ({ ...(await orig<typeof engineApi>()), listEngineAgents: vi.fn(), listExtensions: vi.fn() }))
vi.mock('../../api/turns', async (orig) => ({ ...(await orig<typeof turnsApi>()), listRecentTurns: vi.fn() }))
vi.mock('../../api/agents', async (orig) => ({ ...(await orig<typeof agentsApi>()), listAgents: vi.fn() }))
vi.mock('../../api/engineTools', async (orig) => ({ ...(await orig<typeof toolsApi>()), listEngineTools: vi.fn() }))
vi.mock('../../api/procedures', async (orig) => ({ ...(await orig<typeof proceduresApi>()), listProcedures: vi.fn() }))
vi.mock('./shared', async (orig) => ({ ...(await orig<typeof import('./shared')>()), useStudioContext: () => ({ catalogue: [] }) }))
vi.mock('../../../models/components/ModelSelector/ModelSelector', () => ({ default: () => null }))

const failure = new Error('Request failed with status code 500')
const extension = { id: 'mine', title: 'Mine', describe: '', version: '1', enabled: true, alwaysOn: false, authored: true, latest: [], requires: [], operations: [], groups: [], tools: [], personas: [], procedures: [] }

const render = (ui: ReactNode) => rtlRender(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>)

const saysAndRetries = async (what: string) => {
  const notice = (await screen.findAllByRole('alert')).find((one) => one.textContent?.includes(`Koala could not read its ${what}: Request failed with status code 500`))
  expect(notice, `no notice says the ${what} could not be read`).toBeDefined()
  fireEvent.click(within(notice!).getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(screen.queryAllByRole('alert').filter((one) => one.textContent?.includes(`its ${what}:`))).toHaveLength(0))
}

beforeEach(() => {
  vi.mocked(engineApi.listEngineAgents).mockResolvedValue([])
  vi.mocked(engineApi.listExtensions).mockResolvedValue([extension])
  vi.mocked(turnsApi.listRecentTurns).mockResolvedValue([])
  vi.mocked(agentsApi.listAgents).mockResolvedValue([])
  vi.mocked(toolsApi.listEngineTools).mockResolvedValue([])
  vi.mocked(proceduresApi.listProcedures).mockResolvedValue({ procedures: [], unreadable: [], deleted: [] })
})

describe('studio panels when the Koala cannot read what they offer', () => {
  it('the run panel says it could not read the agents that can run rather than offering none', async () => {
    vi.mocked(engineApi.listEngineAgents).mockRejectedValueOnce(failure)
    render(<RunPanel procedure={starterProcedure('p', 'P')} blockedBecause={undefined} runs={[]} activeRunId={undefined} traces={[]} replayAt={undefined} onStarted={() => undefined} onPickRun={() => undefined} onReplay={() => undefined} onCheckProposed={() => undefined} used={undefined} onOpenProcedure={() => undefined} onOpenAgent={() => undefined} />)
    await saysAndRetries('agents that can run')
  })

  it('trying an agent says it could not read its recent runs rather than that it has none', async () => {
    vi.mocked(turnsApi.listRecentTurns).mockRejectedValueOnce(failure)
    render(<AgentTryIt agent={{ slug: 'koala', name: 'Koala', description: '', loop: 'tool-rounds', tools: [], canDelegateTo: [], inputs: null, mine: false } as never} />)
    await saysAndRetries('recent runs')
    expect(screen.getByText('No runs of Koala yet.')).toBeInTheDocument()
  })

  it('publishing a group says it could not read the extensions rather than offering only a new one', async () => {
    vi.mocked(engineApi.listExtensions).mockRejectedValueOnce(failure)
    const procedure = starterProcedure('p', 'P')
    render(<PublishGroup procedure={procedure} group={{ id: 'g', title: 'G', nodes: [], edges: [] } as never} onChange={() => undefined} onShowGroup={() => undefined} onAnnounce={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: /Publish as operation/ }))
    await saysAndRetries('extensions')
  })

  it.each([
    ['agents', () => vi.mocked(agentsApi.listAgents).mockRejectedValueOnce(failure)],
    ['tools', () => vi.mocked(toolsApi.listEngineTools).mockRejectedValueOnce(failure)],
    ['procedures', () => vi.mocked(proceduresApi.listProcedures).mockRejectedValueOnce(failure)],
  ] as const)('an extension of your own says it could not read your %s rather than that you have none to bundle', async (what, fail) => {
    fail()
    render(<AuthoredExtension extension={extension} onRefused={() => undefined} />)
    await saysAndRetries(what)
  })
})
