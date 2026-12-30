import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import AgentEditor, { type AgentSection } from './AgentEditor'
import { blankAgent, toolProblem } from './agent-forms'
import { Queried } from '../../../../test/queried'
import { refused } from '../../../../test/refused'
import type { Agent, GrantableTool } from '../../api/agents'

const navigate = vi.fn()
const blocker = vi.hoisted(() => ({ options: undefined as { shouldBlockFn: () => boolean; disabled: boolean } | undefined }))
vi.mock('../../api/definition-versions', async () => ({
  ...(await vi.importActual<typeof import('../../api/definition-versions')>('../../api/definition-versions')),
  listVersions: vi.fn(async () => [{ number: 2, name: 'as-elsewhere', at: '2026-12-29T10:00:00.000Z', by: { kind: 'person', id: 'u1' }, changed: ['The prompt: 1 line added'] }]),
}))
vi.mock('@tanstack/react-router', () => ({
  useBlocker: (options: { shouldBlockFn: () => boolean; disabled: boolean }) => { blocker.options = options; return { status: 'idle' } },
  useNavigate: () => navigate,
  Link: ({ children, to, params }: { children: React.ReactNode; to: string; params?: Record<string, string> }) =>
    <a href={Object.entries(params ?? {}).reduce((path, [key, value]) => path.replace(`$${key}`, value), to)}>{children}</a>,
}))

vi.mock('../../api/agents', async () => {
  const actual = await vi.importActual<typeof import('../../api/agents')>('../../api/agents')
  return {
    ...actual,
    listAgents: vi.fn(),
    listGrantableTools: vi.fn(),
    saveAgent: vi.fn(),
    deleteAgent: vi.fn(async () => undefined),
  }
})

vi.mock('../../api/mcp', async () => {
  const actual = await vi.importActual<typeof import('../../api/mcp')>('../../api/mcp')
  return {
    ...actual,
    getMcpCatalogue: vi.fn(async () => ({
      servers: [{ id: 'p1', name: 'playwright', runs: { where: 'workspace', install: [{ via: 'npm', packages: ['@playwright/mcp'] }], start: 'playwright-mcp', port: 8931 }, status: { state: 'captured', tools: 23 }, createdAt: 't', updatedAt: 't' }],
      templates: [],
    })),
  }
})

vi.mock('../../api/procedures', async () => {
  const actual = await vi.importActual<typeof import('../../api/procedures')>('../../api/procedures')
  return {
    ...actual,
    listProcedures: vi.fn(async () => ({
      procedures: [
        { id: 'tool-rounds', version: '2', name: 'Tool rounds', describe: '', mine: false, requires: [] },
        {
          id: 'do-one-task',
          version: '2',
          name: 'Do one task',
          describe: '',
          mine: false,
          requires: [
            { name: 'mark_done', kind: 'tool', node: 'record', why: 'The outcome is recorded for you.' },
            { name: 'judge', kind: 'agent', node: 'judge', why: 'A judge weighs your work.' },
          ],
        },
      ],
      unreadable: [],
    })),
  }
})

vi.mock('../../api/auto-mode', async () => ({
  ...(await vi.importActual<typeof import('../../api/auto-mode')>('../../api/auto-mode')),
  listAutoModeAgents: vi.fn(async () => ['koala']),
  setAgentAutoMode: vi.fn(async (_slug: string, on: boolean) => (on ? ['executor', 'koala'] : ['koala'])),
}))

const { listAgents, listGrantableTools, saveAgent, deleteAgent } = await import('../../api/agents')
const { setAgentAutoMode } = await import('../../api/auto-mode')

const TOOLS: GrantableTool[] = [
  { name: 'read_file', summary: 'Read a file', binding: 'environment', effect: 'read', needs: ['filesystem'] },
  { name: 'search_web', summary: 'Search the web', binding: 'network', effect: 'read', needs: [] },
  { name: 'mark_done', summary: 'Finish a task', binding: 'platform', effect: 'write', needs: [] },
]

const agent = (over: Partial<Agent> = {}): Agent => ({
  slug: 'executor',
  name: 'Executor',
  description: 'Does one task',
  version: '1',
  prompt: 'You do one thing.',
  guidance: '',
  returns: '',
  failures: [],
  procedure: 'do-one-task',
  tools: ['read_file'],
  toolSources: [{ tool: 'read_file', source: 'shipped' }],
  environment: { terminal: true, filesystem: true },
  mine: false,
  image: { state: 'ready', reference: 'registry/koala:abc' },
  ...over,
})


const edit = async (slug: string, only?: AgentSection) => {
  const all = await listAgents()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const shown = render(<QueryClientProvider client={client}><AgentEditor agent={all.find((one) => one.slug === slug)!} agents={all} only={only} /></QueryClientProvider>)
  if (!only) {
    await screen.findByRole('button', { name: 'Add tools' })
    await screen.findByRole('option', { name: 'do-one-task' })
  }
  return shown
}

vi.mock('../../../infrastructure/api/egress', async () => ({
  ...(await vi.importActual<typeof import('../../../infrastructure/api/egress')>('../../../infrastructure/api/egress')),
  listEgressGrants: vi.fn(async () => []),
  revokeEgress: vi.fn(async () => undefined),
}))

const { listEgressGrants, revokeEgress } = await import('../../../infrastructure/api/egress')

beforeEach(() => {
  vi.clearAllMocks()
  const koala = agent({ slug: 'koala', name: 'Koala', tools: [], environment: {}, mine: true })
  delete koala.image
  vi.mocked(listAgents).mockResolvedValue([agent(), koala])
  vi.mocked(listGrantableTools).mockResolvedValue({ tools: TOOLS, languages: ['node', 'python', 'go'] })
})

describe('editing an agent', () => {
  it('takes back one host it may reach, keeping the others', async () => {
    const grant = (id: string, host: string) => ({ id, ownerId: 'u1', agentSlug: 'executor', host, approvedBy: 'u1', approvedAt: '2026-12-01T00:00:00.000Z' })
    vi.mocked(listEgressGrants).mockResolvedValueOnce([grant('g1', 'api.example.com'), grant('g2', 'cdn.example.com')]).mockResolvedValueOnce([grant('g1', 'api.example.com')])
    await edit('executor', 'workspace')

    const row = (await screen.findByText('cdn.example.com')).closest('li')!
    await userEvent.click(within(row).getByRole('button', { name: 'Revoke' }))

    await waitFor(() => expect(screen.queryByText('cdn.example.com')).toBeNull())
    expect(vi.mocked(revokeEgress).mock.calls).toEqual([['g2']])
    expect(screen.getByText('api.example.com')).toBeInTheDocument()
  })

  it('puts a built-in agent in auto mode at once, without saving a copy of it', async () => {
    await edit('executor', 'settings')

    const box = await screen.findByLabelText('Auto mode')
    await waitFor(() => expect(box).toBeEnabled())
    expect(box).not.toBeChecked()
    await userEvent.click(box)

    await waitFor(() => expect(setAgentAutoMode).toHaveBeenCalledWith('executor', true))
    await waitFor(() => expect(screen.getByLabelText('Auto mode')).toBeChecked())
    expect(saveAgent).not.toHaveBeenCalled()
  })

  it('keeps a built-in built in while only its tools change, and offers your own copy once anything else does', async () => {
    await edit('executor')

    expect(screen.getByText(/changing only its tools keeps it built in/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete my copy' })).not.toBeInTheDocument()

    await userEvent.type(screen.getByDisplayValue('You do one thing.'), ' Carefully.')
    expect(screen.getByText(/Your own copy of Executor/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save as my own' })).toBeInTheDocument()
  })

  it('says which tools are built in and which you granted, and gives back a built-in one taken away', async () => {
    vi.mocked(listAgents).mockResolvedValue([agent({
      tools: ['read_file', 'search_web'],
      toolSources: [{ tool: 'read_file', source: 'shipped' }, { tool: 'mark_done', source: 'revoked' }, { tool: 'search_web', source: 'granted' }],
    })])
    await edit('executor')
    const held = within(screen.getByRole('region', { name: 'Tools it holds' }))
    expect(held.getByText('read_file').closest('div')).toHaveTextContent('built in')
    expect(held.getByText('search_web').closest('div')).toHaveTextContent('granted by you')
    expect(held.getByText('Built in, taken away by you')).toBeInTheDocument()

    await userEvent.click(held.getByRole('button', { name: 'Give back mark_done' }))
    expect(held.queryByText('Built in, taken away by you')).toBeNull()
    expect(held.getByText('mark_done').closest('div')).toHaveTextContent('built in')
  })

  it('lists the tools it holds, grouped, and offers the rest to add', async () => {
    await edit('executor')
    const held = within(screen.getByRole('region', { name: 'Tools it holds' }))
    expect(held.getByText('Work in the workspace')).toBeInTheDocument()
    expect(held.getByText('read_file').closest('a')).toHaveAttribute('href', '/agents/tools/read_file')
    expect(held.queryByText('search_web')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Add tools' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Find a tool to add' }), 'web')
    const offered = within(screen.getByRole('region', { name: 'Tools it could be given' }))
    expect(offered.queryByText('mark_done')).toBeNull()
    expect(offered.getByText('search_web')).toBeInTheDocument()
  })

  it('saves the tools it was given and the ones taken away', async () => {
    vi.mocked(saveAgent).mockResolvedValue(agent({ mine: true, tools: ['search_web'] }))
    await edit('executor')
    await userEvent.click(screen.getByRole('button', { name: 'Add tools' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add search_web' }))
    await userEvent.click(screen.getByRole('button', { name: 'Take away read_file' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saveAgent).toHaveBeenCalledWith(expect.objectContaining({
      slug: 'executor',
      tools: ['search_web'],
    })))
  })

  it('names a granted tool the catalogue no longer has, so it can be taken away', async () => {
    vi.mocked(listAgents).mockResolvedValue([agent({ tools: ['read_file', 'gone_tool'] })])
    await edit('executor')
    expect(screen.getByText('No longer in the catalogue')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Take away gone_tool' }))
    expect(screen.queryByText('gone_tool')).toBeNull()
  })

  it('saves how many quiet minutes conclude a conversation', async () => {
    vi.mocked(saveAgent).mockResolvedValue(agent({ mine: true }))
    await edit('executor')
    const minutes = screen.getByRole('textbox', { name: 'Quiet minutes before a conversation concludes' })
    await userEvent.type(minutes, '25')
    await userEvent.click(screen.getByRole('button', { name: 'Save as my own' }))
    await waitFor(() => expect(saveAgent).toHaveBeenCalledWith(expect.objectContaining({ concludeAfterMinutes: 25 })))
  })

  it('never sends letters as its reply ceiling or quiet minutes, and says why they are refused', async () => {
    vi.mocked(saveAgent).mockImplementation(async (saved) => saved)
    await edit('koala')
    await userEvent.type(screen.getByLabelText('Reply ceiling, blank for the window'), 'abc')
    await userEvent.type(screen.getByLabelText('Quiet minutes before a conversation concludes'), 'soon')
    expect(screen.getAllByText(/has to be (a|at least) /).map((said) => said.textContent)).toEqual([
      '"c" was not taken: Reply ceiling has to be a whole number',
      '"n" was not taken: The number of quiet minutes has to be a whole number',
    ])
    await userEvent.type(screen.getByLabelText('Reply ceiling, blank for the window'), '10')
    expect(screen.getByText('Reply ceiling has to be at least 256')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Quiet minutes before a conversation concludes'), '0')
    expect(screen.getByText('The number of quiet minutes has to be at least 1')).toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('Reply ceiling, blank for the window'), '24')
    await userEvent.clear(screen.getByLabelText('Quiet minutes before a conversation concludes'))
    expect(screen.queryByText(/has to be (a|at least) /)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(saveAgent).toHaveBeenCalled())
    expect(vi.mocked(saveAgent).mock.calls[0]![0]).toMatchObject({ model: { replyCeiling: 1024 } })
    expect(vi.mocked(saveAgent).mock.calls[0]![0]).not.toHaveProperty('concludeAfterMinutes')
  })

  it('drops the quiet minutes when cleared, so the default applies', async () => {
    vi.mocked(listAgents).mockResolvedValue([agent({ concludeAfterMinutes: 25 })])
    vi.mocked(saveAgent).mockResolvedValue(agent({ mine: true }))
    await edit('executor')
    await userEvent.clear(screen.getByRole('textbox', { name: 'Quiet minutes before a conversation concludes' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save as my own' }))

    await waitFor(() => expect(saveAgent).toHaveBeenCalled())
    expect(vi.mocked(saveAgent).mock.calls[0]![0]).not.toHaveProperty('concludeAfterMinutes')
  })

  it('saves its name, what it is for, the prompt, what it may do, its reply ceiling and what its workspace has', async () => {
    vi.mocked(saveAgent).mockImplementation(async (saved) => saved)
    await edit('koala')
    const write = async (name: string, words: string) => {
      await userEvent.clear(screen.getByLabelText(name))
      await userEvent.type(screen.getByLabelText(name), words)
    }
    await write('Name', 'Kay')
    await write('What it is for', 'Answers')
    await write('Prompt', 'Be brief.')
    await write('Reply ceiling, blank for the window', '900')
    await write('Languages', 'node, python')
    await userEvent.click(screen.getByLabelText('git'))
    await userEvent.selectOptions(screen.getByLabelText('What it may do with its tools'), 'read')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(saveAgent).toHaveBeenCalled())
    expect(vi.mocked(saveAgent).mock.calls[0]![0]).toMatchObject({
      slug: 'koala', name: 'Kay', description: 'Answers', prompt: 'Be brief.', maxEffect: 'read', model: { replyCeiling: 900 },
      environment: { git: true, languages: ['node', 'python'] },
    })
  })

  it('says why a copy could not be deleted', async () => {
    vi.mocked(deleteAgent).mockRejectedValueOnce(refused(409, { error: 'Koala is running: stop it first.' }))
    await edit('koala')
    await userEvent.click(screen.getByRole('button', { name: 'Delete my copy' }))
    expect(await screen.findByText('Koala is running: stop it first.')).toBeInTheDocument()
  })

  it('only offers to delete an agent of your own', async () => {
    await edit('koala')
    await userEvent.click(screen.getByRole('button', { name: 'Delete my copy' }))

    await waitFor(() => expect(deleteAgent).toHaveBeenCalledWith('koala'))
  })

})

describe('an agent saved elsewhere while it is being edited', () => {
  const mine = (over: Partial<Agent> = {}) => agent({ mine: true, contentName: 'as-opened', ...over })
  const editor = (shown: Agent, over: { onSaved?: () => void } = {}) => <Queried><AgentEditor agent={shown} agents={[shown]} only="prompt" onSaved={over.onSaved ?? (() => undefined)} /></Queried>

  it('sends the contents it was edited from, and then those it saved, though the list still shows the old one', async () => {
    vi.mocked(saveAgent).mockImplementation(async (saved) => ({ ...saved, version: '2', contentName: 'as-saved' }))
    render(editor(mine()))
    await userEvent.type(screen.getByRole('textbox'), ' Once.')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByRole('status')
    await userEvent.type(screen.getByRole('textbox'), ' Twice.')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(saveAgent).toHaveBeenCalledTimes(2))
    expect(vi.mocked(saveAgent).mock.calls.map(([sent]) => sent.contentName)).toEqual(['as-opened', 'as-saved'])
  })

  it('shows the newest at once when nothing is unsaved', () => {
    const shown = render(editor(mine()))
    shown.rerender(editor(mine({ version: '2', contentName: 'as-elsewhere', prompt: 'Theirs.' })))
    expect(screen.getByRole('textbox')).toHaveValue('Theirs.')
  })

  it('keeps unsaved edits and says who saved what, then saves on top of the newest once told to', async () => {
    vi.mocked(saveAgent).mockImplementation(async (saved) => saved)
    const shown = render(editor(mine()))
    await userEvent.type(screen.getByRole('textbox'), ' Mine.')
    shown.rerender(editor(mine({ version: '2', contentName: 'as-elsewhere', prompt: 'Theirs.' })))

    const notice = screen.getByRole('region', { name: 'Saved elsewhere' })
    await waitFor(() => expect(notice).toHaveTextContent('Version 2 · You'))
    expect(screen.getByRole('textbox')).toHaveValue('You do one thing. Mine.')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await userEvent.click(within(notice).getByRole('button', { name: 'Keep my edits, on top of version 2' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(saveAgent).toHaveBeenCalled())
    expect(vi.mocked(saveAgent).mock.calls[0]![0]).toMatchObject({ contentName: 'as-elsewhere', prompt: 'You do one thing. Mine.' })
  })

  it('keeps the edits of a copy the server says was deleted, and saves it again as new once told to', async () => {
    vi.mocked(saveAgent).mockRejectedValueOnce(Object.assign(new Error('409'), { response: { status: 409, data: { error: 'Your copy was deleted since you opened it. Nothing of yours was saved.', since: [] } } }))
    render(editor(mine()))
    await userEvent.type(screen.getByRole('textbox'), ' Mine.')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Your copy was deleted since you opened it. Nothing of yours was saved.')).toBeInTheDocument()
    vi.mocked(saveAgent).mockImplementation(async (saved) => saved)
    await userEvent.click(screen.getByRole('button', { name: 'Keep my edits' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(saveAgent).toHaveBeenCalledTimes(2))
    expect(vi.mocked(saveAgent).mock.calls[1]![0].contentName).toBeUndefined()
  })

  it('asks before Close throws unsaved edits away, and closes at once when there are none', async () => {
    const onClose = vi.fn()
    render(<Queried><AgentEditor agent={mine()} agents={[mine()]} only="prompt" onClose={onClose} /></Queried>)
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)

    await userEvent.type(screen.getByRole('textbox'), ' Mine.')
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(screen.getByRole('textbox')).toHaveValue('You do one thing. Mine.')
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    await userEvent.click(screen.getByRole('button', { name: 'Close and lose my edits' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('has nothing to save until something is edited', async () => {
    render(editor(mine()))
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await userEvent.type(screen.getByRole('textbox'), ' Mine.')
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('asks before leaving only while something is unsaved, and never on the way out of a save', async () => {
    const asked: boolean[] = []
    vi.mocked(saveAgent).mockImplementation(async (saved) => saved)
    render(editor(mine(), { onSaved: () => { asked.push(blocker.options!.shouldBlockFn()) } }))
    expect(blocker.options!.disabled).toBe(true)
    await userEvent.type(screen.getByRole('textbox'), ' Mine.')
    expect(blocker.options!.disabled).toBe(false)
    expect(blocker.options!.shouldBlockFn()).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(asked).toEqual([false]))
  })
})

describe('what a blank agent starts as', () => {
  it('runs the procedure it was given, grants nothing, and is yours', () => {
    expect(blankAgent('tool-rounds')).toMatchObject({ procedure: 'tool-rounds', tools: [], mine: true, environment: {} })
  })
})

describe('warning about a tool the workspace cannot run', () => {
  it('says what the workspace is missing', () => {
    expect(toolProblem(TOOLS[0]!, {})).toBe('needs files')
    expect(toolProblem(TOOLS[0]!, { filesystem: true })).toBeUndefined()
  })

  it('says nothing about a tool that needs nothing of the workspace', () => {
    expect(toolProblem(TOOLS[1]!, {})).toBeUndefined()
  })
})

describe('the languages a workspace can ask for', () => {
  it('names them, and says the rest are installed', async () => {
    await edit('executor')

    expect(screen.getByText(/A workspace can ask for node, python, go/)).toBeInTheDocument()
  })
})

describe('an agent when the catalogue has no MCP servers', () => {
  it('says to add one on the Tools page, which is where they are', async () => {
    const { getMcpCatalogue } = await import('../../api/mcp')
    vi.mocked(getMcpCatalogue).mockResolvedValueOnce({ servers: [], templates: [] })
    const all = await listAgents()
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AgentEditor agent={all[0]!} agents={all} only="tools" /></QueryClientProvider>)
    expect(await screen.findByText('There are no MCP servers in your catalogue yet. Add one on Agents, under Tools → MCP Servers.')).toBeInTheDocument()
  })
})

describe('an agent being edited when the Koala cannot read what it offers', () => {
  const failure = new Error('Request failed with status code 500')
  const openOnly = async (only: AgentSection) => {
    const all = await listAgents()
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AgentEditor agent={all[0]!} agents={all} only={only} /></QueryClientProvider>)
  }
  const saysAndRetries = async (what: string) => {
    const notice = (await screen.findAllByRole('alert')).find((one) => one.textContent?.includes(`Koala could not read its ${what}: Request failed with status code 500`))
    expect(notice).toBeDefined()
    within(notice!).getByRole('button', { name: 'Try again' }).click()
    await waitFor(() => expect(screen.queryAllByRole('alert').filter((one) => one.textContent?.includes(what))).toHaveLength(0))
  }

  it('says it could not read the MCP servers rather than that the catalogue has none', async () => {
    const { getMcpCatalogue } = await import('../../api/mcp')
    vi.mocked(getMcpCatalogue).mockRejectedValueOnce(failure)
    await openOnly('tools')
    await saysAndRetries('MCP servers')
    expect(screen.queryByText(/There are no MCP servers in your catalogue yet/)).toBeNull()
  })

  it('says it could not read the tools it may be granted rather than offering none', async () => {
    vi.mocked(listGrantableTools).mockRejectedValueOnce(failure)
    await openOnly('tools')
    await saysAndRetries('grantable tools')
  })

  it('says it could not read the hosts it may reach rather than that it may reach only the package registries', async () => {
    const { listEgressGrants } = await import('../../../infrastructure/api/egress')
    vi.mocked(listEgressGrants).mockRejectedValueOnce(failure)
    await openOnly('workspace')
    expect((await screen.findAllByRole('alert')).some((one) => one.textContent?.includes('Koala could not read its hosts it may reach'))).toBe(true)
    expect(screen.queryByText(/Only the package registries/)).toBeNull()
  })

  it('says it could not read the procedures rather than offering none to run', async () => {
    const { listProcedures } = await import('../../api/procedures')
    vi.mocked(listProcedures).mockRejectedValueOnce(failure)
    await openOnly('procedure')
    await saysAndRetries('procedures')
  })
})

describe('the grants a procedure requires', () => {
  it('says what they are and why, and will not let you turn one off', async () => {
    vi.mocked(listAgents).mockResolvedValue([agent({ procedure: 'do-one-task', tools: ['read_file', 'mark_done'], agents: ['judge'], mine: true })])
    await edit('executor')

    expect(screen.getByText('What do-one-task needs')).toBeInTheDocument()
    expect(screen.getByText('The outcome is recorded for you.', { exact: false })).toBeInTheDocument()
    expect(screen.getAllByText('do-one-task needs it')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Take away mark_done' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Revoke judge' })).toBeNull()
  })

  it('ticks what the procedure needs when you switch to it', async () => {
    vi.mocked(saveAgent).mockResolvedValue(agent({ mine: true }))
    await edit('executor')
    await userEvent.selectOptions(screen.getByLabelText('Procedure it runs'), 'do-one-task')
    await userEvent.click(screen.getByRole('button', { name: /Save/ }))

    await waitFor(() => expect(saveAgent).toHaveBeenCalled())
    const saved = vi.mocked(saveAgent).mock.calls.at(-1)?.[0]
    expect(saved?.procedure).toBe('do-one-task')
    expect(saved?.tools).toContain('mark_done')
    expect(saved?.agents).toContain('judge')
  })
})

describe('one part of an agent, opened on its own', () => {
  it('shows only that part, and saves the whole agent with that part changed', async () => {
    vi.mocked(saveAgent).mockResolvedValue(agent({ mine: true }))
    await edit('executor', 'prompt')

    expect(screen.getByText('Prompt')).toBeInTheDocument()
    expect(screen.queryByText('Tools it is granted')).toBeNull()
    expect(screen.queryByText('Procedure it runs')).toBeNull()
    await userEvent.type(screen.getByRole('textbox'), ' Carefully.')
    await userEvent.click(screen.getByRole('button', { name: 'Save as my own' }))

    await waitFor(() => expect(saveAgent).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'You do one thing. Carefully.', tools: ['read_file'], procedure: 'do-one-task' })))
  })

  it('holds an MCP server from the catalogue, still built in, and says holding a workspace one rebuilds its image', async () => {
    vi.mocked(saveAgent).mockImplementation(async (saved) => saved)
    await edit('executor')
    const server = await screen.findByRole('checkbox', { name: /playwright/ })
    expect(screen.getByText('in the workspace · 23 tools')).toBeInTheDocument()
    await userEvent.click(server)
    expect(screen.getByText(/installed in this agent's image, so holding one rebuilds it/)).toBeInTheDocument()
    expect(screen.getByText(/changing only its tools keeps it built in/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(saveAgent).toHaveBeenCalledWith(expect.objectContaining({ slug: 'executor', servers: ['playwright'] })))
  })
})

describe('who an agent may hand work to', () => {
  it('shows each hand-off as a grant beside where it came from, takes one away with Revoke, and gives a built-in one back', async () => {
    const research = agent({ slug: 'research', name: 'Research', procedure: 'tool-rounds' })
    const judge = agent({ slug: 'judge', name: 'Judge', procedure: 'tool-rounds' })
    const delivery = agent({ slug: 'delivery', name: 'Delivery', procedure: 'tool-rounds', agents: ['research'], handOffSources: [{ tool: 'research', source: 'shipped' }, { tool: 'judge', source: 'revoked' }] })
    vi.mocked(listAgents).mockResolvedValue([delivery, research, judge])
    vi.mocked(saveAgent).mockResolvedValue(delivery)
    await edit('delivery')

    const held = screen.getByRole('region', { name: 'Agents it may hand work to' })
    expect(within(held).getByText('may hand work to research')).toBeInTheDocument()
    expect(within(held).getByText('built in')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Hand-offs taken away' })).getByText('judge')).toBeInTheDocument()

    await userEvent.click(within(held).getByRole('button', { name: 'Revoke research' }))
    await userEvent.click(screen.getByRole('button', { name: 'Give back judge' }))
    await userEvent.click(screen.getByRole('button', { name: /Save/ }))

    await waitFor(() => expect(saveAgent).toHaveBeenCalled())
    expect(vi.mocked(saveAgent).mock.calls.at(-1)?.[0]?.agents).toEqual(['judge'])
  })
})
