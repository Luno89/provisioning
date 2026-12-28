import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RESEARCH_V2, type Procedure } from '@koala/agent-engine/procedure'
import { starterProcedure } from '../../lib/procedure-drafts'
import ProcedureEditor from './ProcedureEditor'
import { saysItCouldNotRead } from '../../../../test/read-failed'

const { PREPARE } = vi.hoisted(() => ({
  PREPARE: {
    name: 'grove.prepare-worktrees',
    title: 'Prepare Worktrees',
    group: 'Grove',
    describe: 'Gives each leaf its own worktree of the shared workspace.',
    inputs: [{ name: 'leaves', type: 'json', describe: 'The leaves.', required: true }],
    outputs: [{ name: 'items', type: 'json', describe: 'One item per leaf.' }],
    exits: [{ name: 'ready', describe: 'Some leaf has a worktree.' }, { name: 'none', describe: 'No leaf could be prepared.' }],
    settings: { type: 'object', properties: {} },
    summary: 'gives each leaf its own worktree',
    idempotent: true,
  } as const,
}))

const navigate = vi.fn(async () => undefined)

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}))

vi.mock('@monaco-editor/react', () => ({
  default: ({ value, onChange, language }: { value?: string; onChange?: (value: string) => void; language?: string }) => (
    <textarea aria-label={language === 'typescript' ? 'procedure code' : 'procedure json'} value={value ?? ''} onChange={(event) => onChange?.(event.target.value)} />
  ),
}))

vi.mock('../../../../shared/lib/monaco-setup', () => ({}))

vi.mock('../../api/procedures', async () => {
  const actual = await vi.importActual<typeof import('../../api/procedures')>('../../api/procedures')
  return {
    ...actual,
    getProcedure: vi.fn(),
    listProcedures: vi.fn(async () => ({ procedures: [], unreadable: [] })),
    checkProcedureOnServer: vi.fn(async () => []),
    getTrackRecords: vi.fn(async () => [{
      modelKey: 'tabby', modelLabel: 'Tabbyapi-Production', runs: 3, successes: 2,
      typical: { rounds: 4, toolCalls: 6, totalTokens: 12_000, childRuns: 0, wallClockMs: 90_000 }, largestReply: 900, cappedAt: 0,
    }]),
    saveProcedure: vi.fn(),
    deleteProcedure: vi.fn(async () => undefined),
  }
})

vi.mock('../../api/engine', async () => {
  const actual = await vi.importActual<typeof import('../../api/engine')>('../../api/engine')
  return {
    ...actual,
    listEngineAgents: vi.fn(async () => [{ slug: 'research', name: 'Research', description: '', loop: 'research', tools: [], canDelegateTo: [], inputs: null, mine: false }]),
    startRun: vi.fn(async () => ({ runId: 'run-1', agentSlug: 'research', loopId: 'research' })),
    listExtensions: vi.fn(async () => [{ id: 'grove', title: 'Grove', describe: 'Trees of work.', version: '1', requires: [], operations: [PREPARE], groups: [], tools: [], personas: [], procedures: [] }]),
  }
})

vi.mock('../../../models/components/ModelSelector/ModelSelector', () => ({ default: () => <div>model</div> }))

const api = await import('../../api/procedures')
const engine = await import('../../api/engine')

const open = (procedure: Procedure, mine = true) => {
  vi.mocked(api.getProcedure).mockResolvedValue({ procedure, mine })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <div style={{ width: 1400, height: 900 }}>
        <ProcedureEditor procedureId={procedure.id} />
      </div>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.saveProcedure).mockImplementation(async (procedure) => ({ saved: true, procedure: { ...procedure, version: '2' }, problems: [] }))
})

describe('the procedure editor when the Koala cannot read what it offers', () => {
  it.each([
    ['procedures', () => vi.mocked(api.listProcedures).mockRejectedValueOnce(new Error('Request failed with status code 500'))],
    ['agents that can run', () => vi.mocked(engine.listEngineAgents).mockRejectedValueOnce(new Error('Request failed with status code 500'))],
  ] as const)('says it could not read its %s, and stops once it answers again', async (what, fail) => {
    fail()
    open(starterProcedure('fresh', 'Fresh'))
    fireEvent.click(await screen.findByRole('button', { name: 'Checks' }))
    const notice = (await screen.findAllByRole('alert')).find((one) => one.textContent?.includes(`Koala could not read its ${what}: Request failed with status code 500`))
    expect(notice).toBeDefined()
    fireEvent.click(within(notice!).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryAllByRole('alert').filter((one) => one.textContent?.includes(`its ${what}:`))).toHaveLength(0))
  })
})

describe('opening a procedure Koala cannot read', () => {
  it('says it could not read the procedure, with Try again, and opens it once it answers', async () => {
    vi.mocked(api.getProcedure).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    open(starterProcedure('fresh', 'Fresh'))
    await saysItCouldNotRead('procedure fresh', 'Request failed with status code 502', () => screen.findByTitle(/^A piece of text you write/))
  })

  it('says it could not read the platform\'s operations, with Try again', async () => {
    vi.mocked(engine.listExtensions).mockRejectedValueOnce(new Error('Request failed with status code 503'))
    open(starterProcedure('fresh', 'Fresh'))
    await saysItCouldNotRead('platform\'s operations', 'Request failed with status code 503', () => screen.findByTitle(/^A piece of text you write/))
  })

  it('says there is no such procedure only when Koala has none by that name', async () => {
    vi.mocked(api.getProcedure).mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 404'), { response: { status: 404, data: { error: 'No procedure fresh' } } }))
    open(starterProcedure('fresh', 'Fresh'))
    expect(await screen.findByText('There is no procedure called "fresh".')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('the procedure editor', () => {
  it('adds a node from the list, selects it, and shows its settings', async () => {
    open(starterProcedure('fresh', 'Fresh'))
    await userEvent.click(await screen.findByTitle(/^A piece of text you write/))

    expect(await screen.findByRole('heading', { name: 'Text' })).toBeInTheDocument()
    expect(screen.getByText(/unsaved changes/)).toBeInTheDocument()
  })

  it('lists the platform\'s operations under their group, and places one already set to that operation', async () => {
    open(starterProcedure('fresh', 'Fresh'))
    expect(await screen.findByText('Grove')).toBeInTheDocument()
    await userEvent.click(screen.getByTitle(/^Gives each leaf its own worktree/))

    expect(await screen.findByRole('heading', { name: 'Prepare Worktrees' })).toBeInTheDocument()
    expect((await screen.findAllByText(/needs "leaves", and nothing is wired into it/)).length).toBeGreaterThan(0)
  })

  it('saves the draft, shows the new version, and no longer counts it as changed', async () => {
    open(starterProcedure('fresh', 'Fresh'))
    await userEvent.click(await screen.findByTitle(/^A piece of text you write/))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Saved as version 2')
    expect(vi.mocked(api.saveProcedure).mock.calls[0]![0].nodes.map((node) => node.kind)).toEqual(['finish', 'text'])
    expect(screen.queryByText(/unsaved changes/)).not.toBeInTheDocument()
  })

  it('undoes and redoes a change', async () => {
    open(starterProcedure('fresh', 'Fresh'))
    await userEvent.click(await screen.findByTitle(/^A piece of text you write/))
    await userEvent.click(screen.getByTitle('Undo (Ctrl+Z)'))

    expect(screen.queryByText(/unsaved changes/)).not.toBeInTheDocument()
    await userEvent.click(screen.getByTitle('Redo (Ctrl+Shift+Z)'))
    expect(screen.getByText(/unsaved changes/)).toBeInTheDocument()
  })

  it('will not save a procedure with errors, and says why', async () => {
    open({ ...starterProcedure('fresh', 'Fresh'), start: 'missing' })
    await userEvent.click(await screen.findByTitle(/^A piece of text you write/))

    const save = screen.getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled()
    expect(save).toHaveAttribute('title', 'Fix the errors in Problems first')
    await userEvent.click(screen.getByRole('button', { name: /Problems/ }))
    expect(await screen.findByText('the start node "missing" does not exist')).toBeInTheDocument()
  })

  it('shows a built-in read-only, and makes your own copy to edit when asked', async () => {
    open(RESEARCH_V2, false)

    expect(await screen.findByText('Built-in · view only')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByText('Nodes')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Make my own copy to edit' }))

    await waitFor(() => expect(api.saveProcedure).toHaveBeenCalled())
    expect(vi.mocked(api.saveProcedure).mock.calls[0]![0]).toMatchObject({ id: RESEARCH_V2.id, nodes: RESEARCH_V2.nodes })
  })

  it('applies JSON edits to the procedure, but keeps its id', async () => {
    open(starterProcedure('fresh', 'Fresh'))
    await userEvent.click(await screen.findByRole('button', { name: 'JSON' }))
    const json = await screen.findByLabelText('procedure json') as HTMLTextAreaElement

    fireEvent.change(json, { target: { value: json.value.replace('"name": "Fresh"', '"name": "Renamed"') } })
    expect(await screen.findByRole('heading', { name: 'Renamed' })).toBeInTheDocument()

    fireEvent.change(json, { target: { value: json.value.replace('"id": "fresh"', '"id": "other"') } })
    expect(screen.getByText(/the id stays "fresh" here/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Renamed' })).toBeInTheDocument()
  })

  it('opens a built-in group to show what is inside, without letting it be changed', async () => {
    open(RESEARCH_V2, true)
    await screen.findByTitle(/^Sends the system prompt/)
    fireEvent.doubleClick(within(document.querySelector('.react-flow') as HTMLElement).getByText('Model Turn'))

    const trail = screen.getByRole('navigation', { name: 'Where you are' })
    expect(trail).toHaveTextContent('Model Turn')
    expect(trail).toHaveTextContent('built-in group · view only')
    expect(screen.getByTitle(/^Sends the system prompt/)).toBeDisabled()
  })

  it('runs the saved procedure under the chosen agent', async () => {
    open(RESEARCH_V2, true)
    await userEvent.click(await screen.findByRole('button', { name: 'Run' }))
    await userEvent.type(screen.getByLabelText('Run message'), 'what is new?{Enter}')

    await waitFor(() => expect(engine.startRun).toHaveBeenCalledWith({ agent: 'research', message: 'what is new?', inputs: { message: 'what is new?' }, procedure: 'research' }))
  })
  it('refuses a run while there are unsaved changes', async () => {
    open(RESEARCH_V2, true)
    await userEvent.click(await screen.findByRole('button', { name: 'Run' }))
    await userEvent.click(screen.getByTitle('Lay the nodes out left to right in the order they run'))
    expect(await screen.findByText('Save your changes first — a run uses the saved version.')).toBeInTheDocument()
  })
  it("shows how long runs usually take on each model instead of a fixed budget", async () => {
    open(starterProcedure('fresh', 'Fresh'))

    expect(await screen.findByText('Tabbyapi-Production')).toBeInTheDocument()
    expect(screen.getByText('2 of 3 succeeded')).toBeInTheDocument()
    expect(screen.getByText('4 rounds')).toBeInTheDocument()
    expect(screen.getByText('1.5 min')).toBeInTheDocument()
    expect(screen.getByText('900 tokens in its longest reply')).toBeInTheDocument()
    expect(screen.queryByText('0 child runs')).not.toBeInTheDocument()
    expect(screen.queryByText('Would be')).not.toBeInTheDocument()
    expect(screen.queryByText('not enough runs yet')).not.toBeInTheDocument()
    expect(screen.queryByText(/what a limit would be/)).not.toBeInTheDocument()
  })
  it('shows the procedure as builder code, applies edits to it, and points at code that does not read', async () => {
    open(starterProcedure('fresh', 'Fresh'))
    await userEvent.click(await screen.findByRole('button', { name: 'Code' }))
    const code = await screen.findByLabelText('procedure code') as HTMLTextAreaElement

    expect(code.value).toContain("const finish = p.finish('finish', {}, { outcome: 'ok' })")

    fireEvent.change(code, { target: { value: code.value.replace("{ outcome: 'ok' }", "{ outcome: 'failed', reason: 'written in code' }") } })
    expect(await screen.findByText(/unsaved changes/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Canvas' }))
    expect(await screen.findByText(/finishes failed: written in code/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Code' }))
    const again = await screen.findByLabelText('procedure code') as HTMLTextAreaElement
    fireEvent.change(again, { target: { value: again.value.replace("p.start(finish)", "p.start(finish)\n  finish.on('done', finish)") } })
    expect(screen.getByText(/Not applied yet — line \d+, column \d+: Finish "finish" has no exit called "done"/)).toBeInTheDocument()
  })
})
