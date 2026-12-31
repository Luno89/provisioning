import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RESEARCH_V2, type Procedure } from '@koala/agent-engine/procedure'
import { BUDGET_FIELDS, starterProcedure } from '../../lib/procedure-drafts'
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

const blocker = vi.hoisted(() => ({ options: undefined as { shouldBlockFn: () => boolean; disabled: boolean } | undefined }))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useBlocker: (options: { shouldBlockFn: () => boolean; disabled: boolean }) => { blocker.options = options; return { status: 'idle' } },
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
    listProcedures: vi.fn(async () => ({ procedures: [], unreadable: [], deleted: [] })),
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
    listRunTraces: vi.fn(async () => []),
    getRunUsed: vi.fn(async () => null),
    listExtensions: vi.fn(async () => [{ id: 'grove', title: 'Grove', describe: 'Trees of work.', version: '1', requires: [], operations: [PREPARE], groups: [], tools: [], personas: [], procedures: [] }]),
  }
})

vi.mock('../../../models/components/ModelSelector/ModelSelector', () => ({ default: () => <div>model</div> }))

vi.mock('../../api/definition-versions', async () => ({
  ...(await vi.importActual<typeof import('../../api/definition-versions')>('../../api/definition-versions')),
  listVersions: vi.fn(async () => []),
  openVersion: vi.fn(),
}))

const api = await import('../../api/procedures')
const engine = await import('../../api/engine')
const versions = await import('../../api/definition-versions')

let client: QueryClient
const open = (procedure: Procedure, mine = true) => {
  vi.mocked(api.getProcedure).mockResolvedValue({ procedure, mine, contentName: 'as-opened' })
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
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
  vi.mocked(api.saveProcedure).mockImplementation(async (procedure) => ({ saved: true, procedure: { ...procedure, version: '2' }, contentName: 'as-saved', problems: [] }))
})

const savedElsewhere = async (procedure: Procedure): Promise<void> => {
  vi.mocked(versions.listVersions).mockResolvedValue([
    { number: 2, name: 'as-elsewhere', at: '2026-12-29T10:00:00.000Z', by: { kind: 'agent', agent: 'agent-builder', runId: 'r-1' }, from: 'as-opened', changed: ['The name went from "Fresh" to "Elsewhere"'] },
    { number: 1, name: 'as-opened', at: '2026-12-28T10:00:00.000Z', by: { kind: 'person', id: 'u1' }, changed: ['It is new'] },
  ])
  vi.mocked(api.getProcedure).mockResolvedValue({ procedure, mine: true, contentName: 'as-elsewhere' })
  await act(async () => { await client.invalidateQueries({ queryKey: api.procedureKeys.one(procedure.id) }) })
}

const ELSEWHERE: Procedure = { ...starterProcedure('fresh', 'Elsewhere'), version: '2' }

describe('a procedure saved elsewhere while it is open', () => {
  it('shows the newest at once when nothing is unsaved', async () => {
    open(starterProcedure('fresh', 'Fresh'))
    await screen.findByRole('heading', { name: 'Fresh' })
    await savedElsewhere(ELSEWHERE)
    expect(await screen.findByRole('heading', { name: 'Elsewhere' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Saved elsewhere' })).toBeNull()
  })

  it('keeps unsaved edits, says who saved what since, and saves on top of the newest only once told to', async () => {
    open({ ...starterProcedure('fresh', 'Fresh'), version: '1' })
    await userEvent.click(await screen.findByTitle(/^A piece of text you write/))
    await savedElsewhere(ELSEWHERE)

    const notice = await screen.findByRole('region', { name: 'Saved elsewhere' })
    await waitFor(() => expect(notice).toHaveTextContent('Koala, as agent-builder'))
    expect(notice).toHaveTextContent('Version 2 was saved while you were editing version 1')
    expect(notice).toHaveTextContent('The name went from "Fresh" to "Elsewhere"')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    await userEvent.click(within(notice).getByRole('button', { name: 'See what changed' }))
    expect(within(notice).getByLabelText('What changed since the version you edited')).toHaveTextContent('Elsewhere')
    expect(within(notice).getByText(/The name went from "Elsewhere" to "Fresh"/)).toBeInTheDocument()

    await userEvent.click(within(notice).getByRole('button', { name: 'Keep my edits, on top of version 2' }))
    expect(screen.queryByRole('region', { name: 'Saved elsewhere' })).toBeNull()
    expect(screen.getByText(/unsaved changes/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.saveProcedure).toHaveBeenCalled())
    expect(vi.mocked(api.saveProcedure).mock.calls[0]![1]).toBe('as-elsewhere')
    expect(vi.mocked(api.saveProcedure).mock.calls[0]![0].nodes.map((node) => node.kind)).toEqual(['finish', 'text'])
  })

  it('drops the edits and opens the newest when told to', async () => {
    open(starterProcedure('fresh', 'Fresh'))
    await userEvent.click(await screen.findByTitle(/^A piece of text you write/))
    await savedElsewhere(ELSEWHERE)
    await userEvent.click(await screen.findByRole('button', { name: 'Drop my edits and open version 2' }))
    expect(screen.getByRole('heading', { name: 'Elsewhere' })).toBeInTheDocument()
    expect(screen.queryByText(/unsaved changes/)).toBeNull()
  })

  it('offers the same when the server refused the save because it moved on', async () => {
    open(starterProcedure('fresh', 'Fresh'))
    await userEvent.click(await screen.findByTitle(/^A piece of text you write/))
    vi.mocked(api.saveProcedure).mockResolvedValueOnce({ saved: false, problems: [], movedOn: { error: 'This procedure was saved again since the version you edited.', newest: { number: 2, name: 'as-elsewhere', mine: true }, since: [] } })
    vi.mocked(api.getProcedure).mockResolvedValue({ procedure: ELSEWHERE, mine: true, contentName: 'as-elsewhere' })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This procedure was saved again since the version you edited.')
    expect(await screen.findByRole('button', { name: 'Keep my edits, on top of version 2' })).toBeInTheDocument()
  })

  it('keeps the edits of a copy that was deleted elsewhere, and saves them as a copy again once told to', async () => {
    open(starterProcedure('fresh', 'Fresh'))
    await userEvent.click(await screen.findByTitle(/^A piece of text you write/))
    vi.mocked(api.saveProcedure).mockResolvedValueOnce({ saved: false, problems: [], movedOn: { error: 'Your copy was deleted since you opened it. Nothing of yours was saved.', since: [] } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Keep my edits' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.saveProcedure).toHaveBeenCalledTimes(2))
    expect(vi.mocked(api.saveProcedure).mock.calls[1]![1]).toBeUndefined()
  })
})

describe('the versions of the procedure being edited', () => {
  it('says which contents each save was made from', async () => {
    open(starterProcedure('fresh', 'Fresh'))
    await userEvent.click(await screen.findByTitle(/^A piece of text you write/))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByRole('status')
    await userEvent.click(screen.getByTitle(/^A piece of text you write/))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.saveProcedure).toHaveBeenCalledTimes(2))
    expect(vi.mocked(api.saveProcedure).mock.calls.map((call) => call[1])).toEqual(['as-opened', 'as-saved'])
  })

  it('opens its history beside the canvas, and will not restore over unsaved edits', async () => {
    vi.mocked(versions.listVersions).mockResolvedValue([
      { number: 2, name: 'as-opened', at: '2026-12-29T10:00:00.000Z', by: { kind: 'person', id: 'u1' }, from: 'old', changed: ['Moved 1 step about'] },
      { number: 1, name: 'old', at: '2026-12-28T10:00:00.000Z', by: { kind: 'person', id: 'u1' }, changed: ['It is new'] },
    ])
    open(starterProcedure('fresh', 'Fresh'))
    await userEvent.click(await screen.findByRole('button', { name: 'History' }))
    expect(await screen.findByRole('button', { name: 'Restore version 1' })).toBeEnabled()
    expect(screen.getByText('in use now')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Canvas' }))
    await userEvent.click(await screen.findByTitle(/^A piece of text you write/))
    await userEvent.click(screen.getByRole('button', { name: 'History' }))
    expect(await screen.findByRole('button', { name: 'Restore version 1' })).toBeDisabled()
  })

  it('asks before leaving only while something is unsaved', async () => {
    open(starterProcedure('fresh', 'Fresh'))
    await screen.findByTitle(/^A piece of text you write/)
    expect(blocker.options).toMatchObject({ disabled: true })
    await userEvent.click(screen.getByTitle(/^A piece of text you write/))
    expect(blocker.options!.disabled).toBe(false)
    expect(blocker.options!.shouldBlockFn()).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByRole('status')
    expect(blocker.options!.shouldBlockFn()).toBe(false)
  })

  it('opens exactly the version a run used', async () => {
    vi.mocked(engine.getRunUsed).mockResolvedValue({ procedure: { id: 'research', name: 'as-run' }, agent: { id: 'research', name: 'as-agent', number: 4 }, agents: [], tools: [], servers: [] })
    vi.mocked(versions.openVersion).mockResolvedValue({ name: 'as-run', contents: { id: 'research', name: 'As the run had it' } })
    open(RESEARCH_V2, true)
    await userEvent.click(await screen.findByRole('button', { name: 'Run' }))
    await userEvent.type(screen.getByLabelText('Run message'), 'what is new?{Enter}')
    await userEvent.click(await screen.findByRole('button', { name: 'procedure (never saved under a number)' }))
    expect(await screen.findByLabelText(/^What the run used.*whole$/)).toHaveTextContent('As the run had it')
    expect(versions.openVersion).toHaveBeenCalledWith('procedure', 'research', 'as-run')
    expect(engine.getRunUsed).toHaveBeenCalledWith('run-1')

    await userEvent.click(screen.getByRole('button', { name: 'agent research v4' }))
    expect(navigate).toHaveBeenCalledWith({ to: '/agents/agent/$slug/$part', params: { slug: 'research', part: 'history' }, search: { version: 'as-agent' } })
  })

  it('has nothing to save while nothing changed, by its button or by Ctrl+S', async () => {
    open(starterProcedure('fresh', 'Fresh'))
    expect(await screen.findByRole('button', { name: 'Save' })).toBeDisabled()
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    await userEvent.click(screen.getByTitle(/^A piece of text you write/))
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    await screen.findByRole('status')
    expect(vi.mocked(api.saveProcedure).mock.calls.map(([sent]) => sent.nodes.length)).toEqual([starterProcedure('fresh', 'Fresh').nodes.length + 1])
  })

  it('says nothing changed when what it sends is what is already saved', async () => {
    open(starterProcedure('fresh', 'Fresh'))
    vi.mocked(api.saveProcedure).mockImplementationOnce(async (procedure) => ({ saved: true, procedure: { ...procedure, version: '1' }, contentName: 'as-opened', problems: [], unchanged: true }))
    await userEvent.click(await screen.findByTitle(/^A piece of text you write/))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Nothing changed, so it is still version 1')
  })
})

describe('a built-in, opened to read', () => {
  it('shows its name, what it does and its limits as fields that cannot be typed in, and says why', async () => {
    open(RESEARCH_V2, false)
    expect(await screen.findByLabelText('Name')).toBeDisabled()
    expect(screen.getByLabelText(/^What it does/)).toBeDisabled()
    for (const limit of BUDGET_FIELDS) expect(screen.getByTitle(limit.describe)).toBeDisabled()
    expect(screen.getByText('This is a built-in. Make your own copy to change its name, what it does or its limits.')).toBeInTheDocument()
  })

  it('lets the same fields of your own copy be changed', async () => {
    open(RESEARCH_V2, true)
    expect(await screen.findByLabelText('Name')).toBeEnabled()
    expect(screen.queryByText(/This is a built-in\. Make your own copy/)).toBeNull()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Look things up' } })
    fireEvent.change(screen.getByLabelText(/^What it does/), { target: { value: 'Finds what is asked for.' } })
    expect(screen.getByRole('heading', { name: 'Look things up' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByRole('status')
    expect(vi.mocked(api.saveProcedure).mock.calls[0]![0]).toMatchObject({ id: RESEARCH_V2.id, name: 'Look things up', describe: 'Finds what is asked for.' })
  })

  it('takes only whole numbers as its hard limits, and says why it refuses the rest', async () => {
    open({ ...RESEARCH_V2, budget: {} }, true)
    const rounds = await screen.findByLabelText('Rounds')
    await userEvent.type(rounds, '-')
    expect(screen.getByText('"-" was not taken: Rounds has to be a whole number')).toBeInTheDocument()
    await userEvent.type(rounds, '12')
    await userEvent.type(screen.getByLabelText('Tokens'), '5000')
    await userEvent.type(screen.getByLabelText('Tool calls'), '7')
    await userEvent.clear(screen.getByLabelText('Tool calls'))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByRole('status')
    expect(vi.mocked(api.saveProcedure).mock.calls[0]![0].budget).toEqual({ maxRounds: 12, maxTokens: 5000 })
  })
})

describe('a copy of a procedure', () => {
  const nameCopy = async (name: string) => {
    open(starterProcedure('fresh', 'Fresh'))
    await userEvent.click(await screen.findByRole('button', { name: 'Save as copy' }))
    fireEvent.change(screen.getByLabelText('Name of the copy'), { target: { value: name } })
  }

  it('is saved under the name given it, and opened', async () => {
    await nameCopy('Second Look')
    await userEvent.type(screen.getByLabelText('Name of the copy'), '{Enter}')
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/agents/procedures/$procedureId', params: { procedureId: 'second-look' } }))
    expect(vi.mocked(api.saveProcedure).mock.calls[0]![0]).toMatchObject({ id: 'second-look', name: 'Second Look' })
    expect(screen.queryByLabelText('Name of the copy')).toBeNull()
  })

  it('is not saved without a name, or under one already taken', async () => {
    vi.mocked(api.listProcedures).mockResolvedValue({ procedures: [{ id: 'second-look', version: '1', name: 'Second Look', describe: '', mine: true, ofBuiltIn: false, requires: [] }], unreadable: [], deleted: [] })
    await nameCopy('Second Look')
    expect(await screen.findByText('"second-look" is already taken')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Name of the copy'), '{Enter}')
    fireEvent.change(screen.getByLabelText('Name of the copy'), { target: { value: '' } })
    expect(screen.getByText('give the copy a name')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save copy' })).toBeDisabled()
    expect(api.saveProcedure).not.toHaveBeenCalled()
    vi.mocked(api.listProcedures).mockResolvedValue({ procedures: [], unreadable: [], deleted: [] })
  })

  it.each([
    ['Koala refused what is in it', () => vi.mocked(api.saveProcedure).mockResolvedValueOnce({ saved: false, problems: [{ severity: 'error', message: 'There is no operation "gone"' } as never] }), 'The copy was not saved — There is no operation "gone"'],
    ['Koala did not answer', () => vi.mocked(api.saveProcedure).mockRejectedValueOnce(new Error('Request failed with status code 502')), 'The copy was not saved — Request failed with status code 502'],
  ] as const)('says why it was not saved when %s, and keeps the name typed', async (_, fail, said) => {
    fail()
    await nameCopy('Second Look')
    await userEvent.click(screen.getByRole('button', { name: 'Save copy' }))
    expect(await screen.findByText(said)).toBeInTheDocument()
    expect(screen.getByLabelText('Name of the copy')).toHaveValue('Second Look')
    expect(navigate).not.toHaveBeenCalled()
  })
})

describe('deleting your copy of a procedure', () => {
  const ask = async () => {
    open(starterProcedure('fresh', 'Fresh'))
    await userEvent.click(await screen.findByTitle(/^Delete your copy\./))
  }

  it('asks first, keeps it when told to, and leads back to the procedures once it is gone', async () => {
    await ask()
    await userEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(api.deleteProcedure).not.toHaveBeenCalled()
    await userEvent.click(screen.getByTitle(/^Delete your copy\./))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/agents/procedures' }))
    expect(vi.mocked(api.deleteProcedure).mock.calls[0]![0]).toBe('fresh')
  })

  it('says why it could not be deleted, and stays on it', async () => {
    vi.mocked(api.deleteProcedure).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    await ask()
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('Your copy was not deleted — Request failed with status code 502')).toBeInTheDocument()
    expect(navigate).not.toHaveBeenCalled()
  })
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
