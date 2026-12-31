import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import AgentFile from './AgentFile'
import type { Agent } from '../../api/agents'
import { failingReads } from '../../../../test/read-failed'

const { seen, stub } = await vi.hoisted(() => import('../../../../test/stubbed'))

const went = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', async () => (await import('../../../../test/explorer-router')).explorerRouter({}, went))

vi.mock('./AgentEditor', () => stub('editor'))
vi.mock('./DefinitionHistory', () => stub('history'))
vi.mock('./AgentTryIt', () => stub('try'))
vi.mock('./ProcedureEditor', () => stub('canvas'))
vi.mock('../../../memory/components/Memories', () => stub('memories'))
vi.mock('../../../checks/components/CheckList', () => stub('checks'))
vi.mock('../../../checks/components/Coverage', () => stub('coverage'))
vi.mock('../../../checks/components/ComparePanel', () => stub('compare'))
vi.mock('../../../checks/components/PracticesPanel', () => stub('practices'))
vi.mock('../../../checks/components/ProposalsPanel', () => stub('proposals'))
vi.mock('../../../checks/components/ChangesPanel', () => stub('changes'))
vi.mock('../../../checks/shared', async () => {
  const { switchableRead } = await import('../../../../test/read-failed')
  return {
    useScenarios: switchableRead('scenarios', []),
    useLevel2Runs: switchableRead('runs', []),
    usePractices: switchableRead('practices', []),
    useProposals: switchableRead('proposals', []),
    useChanges: switchableRead('changes', []),
  }
})
vi.mock('./shared', () => ({
  useAgents: () => ({ data: [{ slug: 'research', recallsMemories: true }, { slug: 'koala', recallsMemories: true }] }),
  useEngineAgents: () => ({ data: [] }),
  useProcedureList: () => ({ data: { procedures: [], unreadable: [] } }),
}))

const agent = (over: Partial<Agent> = {}): Agent => ({
  slug: 'research', name: 'Research', description: 'Looks things up', version: '1', prompt: '', guidance: '', returns: '', failures: [],
  procedure: 'research-loop', tools: ['read_file'], agents: [], environment: {}, mine: false, recallsMemories: true,
  usedBy: [{ kind: 'hand-off', by: 'koala' }, { kind: 'procedure', by: 'delivery' }], ...over,
})

beforeEach(() => { seen.props = {}; failingReads.clear() })

describe('a part of an agent, opened like a file', () => {
  it('claims nothing at a glance about its practices, checks or changes when they could not be read', () => {
    failingReads.add('scenarios').add('practices').add('changes')
    render(<AgentFile agent={agent()} file="overview" />)
    expect(screen.getByRole('alert')).toHaveTextContent('Koala could not read its checks: Request failed with status code 502')
    expect(screen.queryByText('no checks yet')).toBeNull()
    expect(screen.queryByText(/practices? live/)).toBeNull()
    expect(screen.getByText('practices could not be read · recalls the shared memories')).toBeInTheDocument()
    expect(screen.queryByText('nothing waiting for you')).toBeNull()
    expect(screen.getAllByText('could not be read')).toHaveLength(2)
  })

  it('opens on how the agent is used and a line per part, each opening that part', () => {
    render(<AgentFile agent={agent()} file="overview" />)
    expect(screen.getByText('handed work by koala')).toBeInTheDocument()
    expect(screen.getByText('run by the delivery procedure')).toBeInTheDocument()
    expect(screen.getByText('runs research-loop').closest('a')).toHaveAttribute('href', '/agents/agent/research/procedure')
    expect(screen.getByText('no checks yet')).toBeInTheDocument()
  })

  it('says when nothing uses it', () => {
    render(<AgentFile agent={agent({ usedBy: [] })} file="overview" />)
    expect(screen.getByText(/Nothing uses it yet/)).toBeInTheDocument()
  })

  it('opens just that part of its definition in the editor', () => {
    render(<AgentFile agent={agent()} file="tools" />)
    expect(seen.props.editor).toMatchObject({ only: 'tools', agent: { slug: 'research' } })
  })

  it('goes back to the agents once its copy is deleted, and stays on the part when it is saved', () => {
    render(<AgentFile agent={agent()} file="settings" />)
    act(() => { (seen.props.editor!.onSaved as () => void)() })
    expect(went).not.toHaveBeenCalled()
    act(() => { (seen.props.editor!.onDeleted as () => void)() })
    expect(went).toHaveBeenCalledWith({ to: '/agents' })
  })

  it('opens its memories, checks and coverage scoped to it, with the tools it holds and its runs to compare', () => {
    render(<AgentFile agent={agent()} file="memories" />)
    expect(seen.props.memories).toMatchObject({ sharedWith: ['koala'] })
    render(<AgentFile agent={agent()} file="checks" />)
    expect(seen.props.checks).toMatchObject({ scope: { agent: 'research' } })
    render(<AgentFile agent={agent()} file="coverage" />)
    expect(seen.props.coverage).toMatchObject({ scope: { agent: 'research', heldTools: ['read_file'] } })
    expect(seen.props.compare).toMatchObject({ scope: { agent: 'research' } })
  })

  it('opens the procedure it runs, and closes the choice of another once one is saved', () => {
    render(<AgentFile agent={agent()} file="procedure" />)
    expect(seen.props.canvas).toEqual({ procedureId: 'research-loop' })
    expect(screen.queryByTestId('editor')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Run a different procedure' }))
    expect(screen.getByTestId('editor')).toBeInTheDocument()
    expect(seen.props.editor).toMatchObject({ only: 'procedure', agent: { slug: 'research' }, agents: [{ slug: 'research' }, { slug: 'koala' }] })

    act(() => { (seen.props.editor!.onSaved as () => void)() })
    expect(screen.queryByTestId('editor')).toBeNull()
    expect(screen.getByRole('button', { name: 'Run a different procedure' })).toBeInTheDocument()
  })

  it('opens its history, marking what is in use now', () => {
    render(<AgentFile agent={agent({ contentName: 'as-it-is' })} file="history" />)
    expect(seen.props.history).toMatchObject({ kind: 'agent', id: 'research', current: 'as-it-is' })
    expect(seen.props.history?.open).toBeUndefined()
    render(<AgentFile agent={agent({ contentName: 'as-it-is' })} file="history" version="as-run" />)
    expect(seen.props.history).toMatchObject({ open: 'as-run' })
  })

  it('says an agent that recalls nothing sees only its practices', () => {
    render(<AgentFile agent={agent({ recallsMemories: false })} file="memories" />)
    expect(seen.props.memories).toBeUndefined()
    expect(screen.getByText(/Research recalls no memories/)).toBeInTheDocument()
  })
})
