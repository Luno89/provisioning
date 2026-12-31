import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AgentExplorer from './AgentExplorer'
import type { Agent } from '../../api/agents'

const params = vi.hoisted(() => ({ slug: undefined as string | undefined, part: undefined as string | undefined, version: undefined as string | undefined }))
const { seen, stub, went } = await vi.hoisted(() => import('../../../../test/stubbed'))

vi.mock('@tanstack/react-router', async () => (await import('../../../../test/explorer-router')).explorerRouter(params, went))
vi.mock('./AgentFile', () => stub('file'))
vi.mock('./AgentEditor', () => stub('editor'))
vi.mock('./DefinitionHistory', () => stub('history'))
const listening = vi.hoisted(() => vi.fn())

const agent = (slug: string, usedBy: NonNullable<Agent['usedBy']>): Agent => ({
  slug, name: slug[0]!.toUpperCase() + slug.slice(1), description: '', version: '1', prompt: '', guidance: '', returns: '', failures: [],
  procedure: 'tool-rounds', tools: [], environment: {}, mine: false, usedBy,
})

vi.mock('./shared', () => ({
  errorMessage: (err: unknown) => String(err),
  useAgents: () => ({ isPending: false, isError: false, data: [
    agent('koala', [{ kind: 'chat', by: 'every new conversation' }]),
    agent('research', [{ kind: 'hand-off', by: 'koala' }]),
    agent('memory-keeper', [{ kind: 'platform', by: 'remembers' }]),
    agent('spare', []),
  ] }),
  useProcedureList: () => ({ data: { procedures: [{ id: 'tool-rounds' }], unreadable: [], deleted: [] } }),
  useDeletedAgents: () => ({ data: [{ id: 'digger', last: 3, at: '2026-12-29T10:00:00.000Z' }] }),
  useDefinitionSaves: listening,
}))
vi.mock('../../../checks/shared', () => ({
  useScenarios: () => ({ data: [{ id: 's', name: 's', describe: '', agent: 'koala', procedure: { id: 'p' }, input: { message: 'x' }, expect: {} }] }),
  useLevel2Runs: () => ({ data: [{ id: 'r', state: 'done', startedAt: '2026-10-07', scenarios: ['s'], finished: 1, results: [{ scenarioId: 's', passed: false }] }] }),
  useProposals: () => ({ data: [{ status: 'proposed', scenario: { agent: 'koala' } }] }),
  useChanges: () => ({ data: [] }),
}))

vi.mock('../../../infrastructure', () => ({ RunsOnItsOwn: () => <section aria-label="Runs on its own" /> }))

beforeEach(() => {
  seen.props = {}
  went.mockClear()
  params.slug = undefined
  params.part = undefined
  params.version = undefined
})

const tree = () => within(screen.getByRole('complementary', { name: 'Agents' }))

describe('the agents explorer', () => {
  it('groups the agents by how they are used, and says what agents are and where their default model is set when none is open', () => {
    render(<AgentExplorer />)
    expect(tree().getAllByRole('button').map((button) => button.textContent?.trim()).filter((text) => /^(You talk to|Run by|Handed|Not used)/.test(text ?? ''))).toEqual([
      'You talk to1', 'Run by the platform1', 'Handed work by other agents1', 'Not used yet1',
    ])
    expect(screen.getByText(/grouped by how they are used/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Models' })).toHaveAttribute('href', '#/models')
    expect(screen.getByRole('region', { name: 'Runs on its own' })).toBeInTheDocument()
    expect(seen.props.file).toBeUndefined()
  })

  it('opens an agent\'s history at the version its address names, as a run\'s link does', () => {
    params.slug = 'koala'
    params.part = 'history'
    params.version = 'as-the-run-had-it'
    render(<AgentExplorer />)
    expect(seen.props.file).toMatchObject({ file: 'history', version: 'as-the-run-had-it' })
  })

  it('opens an agent at its overview, with its parts in the tree like files and what needs looking at marked', () => {
    params.slug = 'koala'
    render(<AgentExplorer />)
    expect(seen.props.file).toMatchObject({ agent: { slug: 'koala' }, file: 'overview' })
    expect(tree().getByText('Prompt').closest('a')).toHaveAttribute('href', '/agents/agent/koala/prompt')
    expect(screen.queryByRole('region', { name: 'Runs on its own' })).toBeNull()
    expect(tree().getByText('Checks').closest('a')).toHaveTextContent('1 ✕')
    expect(tree().getByText('Proposed changes').closest('a')).toHaveTextContent('1')
  })

  it('shows the part that was clicked, with the path to it above', () => {
    params.slug = 'koala'
    params.part = 'prompt'
    render(<AgentExplorer />)
    expect(seen.props.file).toMatchObject({ file: 'prompt' })
    expect(screen.getByRole('navigation', { name: 'Path' })).toHaveTextContent('AgentsKoalaPrompt')
  })

  it('lists the agents that were deleted, their versions still there to restore, and hears what is saved elsewhere', async () => {
    render(<AgentExplorer />)
    expect(screen.getByText('digger')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Show the versions of digger' }))
    expect(seen.props.history).toMatchObject({ kind: 'agent', id: 'digger', current: undefined })
    expect(listening).toHaveBeenCalled()
  })

  it('has its history in the tree beside its other parts', () => {
    params.slug = 'koala'
    render(<AgentExplorer />)
    expect(tree().getByText('History').closest('a')).toHaveAttribute('href', '/agents/agent/koala/history')
  })

  it('finds an agent by name', async () => {
    render(<AgentExplorer />)
    await userEvent.type(screen.getByRole('textbox', { name: 'Find in agents' }), 'memo')
    expect(tree().getByText('memory-keeper')).toBeInTheDocument()
    expect(tree().queryByText('koala')).toBeNull()
  })

  it('starts a new agent from a name', async () => {
    render(<AgentExplorer />)
    await userEvent.click(screen.getByRole('button', { name: 'New agent' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Name of the new agent' }), 'Digger Deluxe{Enter}')
    expect(seen.props.editor).toMatchObject({ agent: { slug: 'digger-deluxe', name: 'Digger Deluxe', mine: true } })
  })

  it('opens the new agent once it is saved, and goes back to what was open when it is closed unsaved', async () => {
    const start = async () => {
      await userEvent.click(screen.getByRole('button', { name: 'New agent' }))
      await userEvent.type(screen.getByRole('textbox', { name: 'Name of the new agent' }), 'Digger{Enter}')
    }
    render(<AgentExplorer />)
    await start()
    act(() => { (seen.props.editor!.onClose as () => void)() })
    expect(screen.queryByTestId('editor')).toBeNull()
    expect(went).not.toHaveBeenCalled()

    await start()
    act(() => { (seen.props.editor!.onSaved as (saved: Agent) => void)(agent('digger', [])) })
    expect(screen.queryByTestId('editor')).toBeNull()
    expect(went).toHaveBeenCalledWith({ to: '/agents/agent/$slug', params: { slug: 'digger' } })
  })

  it('says so when there is no such agent or part', () => {
    params.slug = 'koala'
    params.part = 'nonsense'
    render(<AgentExplorer />)
    expect(screen.getByText('Koala has no part called “nonsense”.')).toBeInTheDocument()
  })
})
