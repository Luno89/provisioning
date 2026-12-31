import type { ReactNode } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render as rtlRender, screen, fireEvent, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import AgentExplorer from './AgentExplorer'
import ToolExplorer from './ToolExplorer'
import DependencyExplorer from './DependencyExplorer'
import ProcedureExplorer from './ProcedureExplorer'
import McpServerExplorer from './McpServerExplorer'
import AgentFile from './AgentFile'
import type { Agent } from '../../api/agents'

const params = vi.hoisted(() => ({ current: {} as Record<string, string | undefined> }))
const reads = vi.hoisted(() => ({ failing: '' as string, retried: [] as string[] }))

vi.mock('@tanstack/react-router', () => ({
  useParams: () => params.current,
  useSearch: () => ({}),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}))

const { read, stub } = vi.hoisted(() => ({
  read: (name: string, data: unknown) => () => (reads.failing === name
    ? { data: undefined, isPending: false, isError: true, error: new Error('Request failed with status code 500'), refetch: async () => { reads.retried.push(name) } }
    : { data, isPending: false, isError: false, error: null, refetch: async () => undefined }),
  stub: () => ({ default: () => null }),
}))

const { agent, tool, procedure, server } = vi.hoisted(() => ({
  agent: { slug: 'koala', name: 'Koala', description: '', version: '1', prompt: '', guidance: '', returns: '', failures: [], procedure: 'tool-rounds', tools: [], environment: {}, mine: false, usedBy: [] } as unknown as Agent,
  tool: { name: 'read_file', summary: 'reads', binding: 'environment', effect: 'read', grantedTo: [], mine: false },
  procedure: { id: 'tool-rounds', name: 'Tool rounds', version: '1', describe: '', mine: false, requires: [] },
  server: { id: 's1', name: 'files', status: { state: 'captured' }, runs: { where: 'hosted' }, tools: [], needs: [] },
}))

vi.mock('./shared', async (orig) => ({
  ...(await orig<typeof import('./shared')>()),
  useAgents: read('agents', [agent]),
  useEngineAgents: read('agents that can run', []),
  useProcedureList: read('procedures', { procedures: [procedure], unreadable: [], deleted: [] }),
  useDeletedAgents: read('deleted agents', []),
  useEngineTools: read('tools', [tool]),
  useMcpCatalogue: read('MCP servers', { servers: [server], templates: [] }),
}))
vi.mock('../../../checks/shared', async (orig) => ({
  ...(await orig<typeof import('../../../checks/shared')>()),
  useScenarios: read('checks', []),
  useLevel2Runs: read('check runs', []),
  useProposals: read('proposed checks', []),
  useChanges: read('proposed agent changes', []),
  useToolNotes: read('tool notes', []),
  usePractices: read('practices', []),
}))
vi.mock('../../api/workspaceDependencies', async (orig) => ({
  ...(await orig<typeof import('../../api/workspaceDependencies')>()),
  useDependencies: read('workspace dependencies', []),
}))
vi.mock('./AgentEditor', stub)
vi.mock('./ToolEditor', stub)
vi.mock('./ProcedureEditor', stub)
vi.mock('./AgentTryIt', stub)
vi.mock('./DefinitionHistory', stub)
vi.mock('../../../checks/components/CheckList', stub)
vi.mock('../../../checks/components/Coverage', stub)
vi.mock('../../../checks/components/ComparePanel', stub)
vi.mock('../../../checks/components/PracticesPanel', stub)
vi.mock('../../../checks/components/ProposalsPanel', stub)
vi.mock('../../../checks/components/ChangesPanel', stub)
vi.mock('../../../checks/components/ToolNotesPanel', stub)

const render = (ui: ReactNode) => rtlRender(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>)

beforeEach(() => {
  params.current = {}
  reads.failing = ''
  reads.retried = []
})

const saysUnread = (what: string) => {
  const notices = screen.getAllByRole('alert')
  const notice = notices.find((one) => one.textContent?.includes(`Koala could not read its ${what}: Request failed with status code 500`))
  expect(notice, `no notice says the ${what} could not be read`).toBeDefined()
  fireEvent.click(within(notice!).getByRole('button', { name: 'Try again' }))
  expect(reads.retried).toContain(what)
}

describe('the studio when the Koala cannot read what it shows', () => {
  it.each(['agents', 'procedures', 'checks', 'check runs', 'proposed checks', 'proposed agent changes', 'deleted agents'])('the agents explorer says it could not read its %s', (what) => {
    reads.failing = what
    render(<AgentExplorer />)
    saysUnread(what)
  })

  it('the agents explorer does not say an agent is missing when the agents could not be read', () => {
    reads.failing = 'agents'
    params.current = { slug: 'koala' }
    render(<AgentExplorer />)
    expect(screen.queryByText(/There is no agent called/)).toBeNull()
  })

  it.each(['tools', 'MCP servers', 'workspace dependencies', 'checks', 'check runs'])('the tools explorer says it could not read its %s', (what) => {
    reads.failing = what
    render(<ToolExplorer />)
    saysUnread(what)
  })

  it.each(['agents', 'procedures', 'checks', 'check runs', 'tool notes'])('a tool\'s overview says it could not read its %s', (what) => {
    reads.failing = what
    params.current = { name: 'read_file' }
    render(<ToolExplorer />)
    saysUnread(what)
  })

  it('the dependencies explorer does not say a dependency is missing when they could not be read', () => {
    reads.failing = 'workspace dependencies'
    params.current = { name: 'jq' }
    render(<DependencyExplorer />)
    saysUnread('workspace dependencies')
    expect(screen.queryByText(/There is no workspace dependency called/)).toBeNull()
  })

  it.each(['procedures', 'agents', 'checks', 'check runs'])('the procedures explorer says it could not read its %s', (what) => {
    reads.failing = what
    render(<ProcedureExplorer />)
    saysUnread(what)
  })

  it.each(['agents', 'checks', 'check runs'])('a procedure\'s overview says it could not read its %s', (what) => {
    reads.failing = what
    params.current = { procedureId: 'tool-rounds' }
    render(<ProcedureExplorer />)
    saysUnread(what)
  })

  it('the procedures explorer does not say a procedure is missing when they could not be read', () => {
    reads.failing = 'procedures'
    params.current = { procedureId: 'tool-rounds' }
    render(<ProcedureExplorer />)
    expect(screen.queryByText(/There is no procedure called/)).toBeNull()
  })

  it('the MCP servers explorer says it could not read its MCP servers, and calls none missing', () => {
    reads.failing = 'MCP servers'
    params.current = { id: 's1' }
    render(<McpServerExplorer />)
    saysUnread('MCP servers')
    expect(screen.queryByText(/There is no MCP server here/)).toBeNull()
  })

  it('an MCP server says it could not read the agents that may hold it', () => {
    reads.failing = 'agents'
    params.current = { id: 's1' }
    render(<McpServerExplorer />)
    saysUnread('agents')
  })

  it.each(['checks', 'check runs', 'practices', 'proposed checks', 'proposed agent changes'])('an agent\'s overview says it could not read its %s', (what) => {
    reads.failing = what
    render(<AgentFile agent={agent} file="overview" />)
    saysUnread(what)
  })

  it.each([
    ['agents', 'hand-offs'],
    ['procedures', 'checks'],
    ['agents that can run', 'try'],
    ['proposed checks', 'changes'],
    ['proposed agent changes', 'changes'],
  ] as const)('an agent\'s file says it could not read its %s', (what, file) => {
    reads.failing = what
    render(<AgentFile agent={agent} file={file} />)
    saysUnread(what)
    expect(screen.queryByText(/Nothing is waiting/)).toBeNull()
  })
})
