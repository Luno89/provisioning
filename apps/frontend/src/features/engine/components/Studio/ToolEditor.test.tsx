import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ToolEditor from './ToolEditor'
import { blanksIn, blankTool, commandProblems } from './tool-forms'
import type { EngineTool } from '../../api/engineTools'
import { Queried } from '../../../../test/queried'
import { refused } from '../../../../test/refused'
import { unsavedNow } from '../../../platform'

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children, to, params }: { children: React.ReactNode; to: string; params?: Record<string, string> }) =>
    <a href={Object.entries(params ?? {}).reduce((path, [key, value]) => path.replace(`$${key}`, value), to)}>{children}</a>,
}))

vi.mock('../../api/workspaceDependencies', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/workspaceDependencies')>()),
  useDependencies: () => ({ isPending: false, data: ['jq', 'koala-e2e'].map((name) => ({ name, summary: `${name}.`, provides: [name], install: [], mine: false, script: false, usedBy: { tools: [], servers: [], dependencies: [], steps: [], trees: [] } })) }),
}))

vi.mock('../../api/engineTools', async () => {
  const actual = await vi.importActual<typeof import('../../api/engineTools')>('../../api/engineTools')
  return {
    ...actual,
    listEngineTools: vi.fn(),
    saveEngineTool: vi.fn(),
    deleteEngineTool: vi.fn(async () => undefined),
  }
})

const { listEngineTools, saveEngineTool, deleteEngineTool } = await import('../../api/engineTools')

const tool = (over: Partial<EngineTool> = {}): EngineTool => ({
  name: 'count_lines',
  summary: 'Counts the lines that match',
  binding: 'environment',
  effect: 'read',
  idempotent: false,
  openWorld: false,
  parameters: { type: 'object', properties: { pattern: { type: 'string', description: 'what to look for' } } },
  returns: 'the number of matching lines',
  failures: [{ when: 'the path does not exist', says: 'no such file' }],
  command: 'rg --count {pattern}',
  needs: ['jq'],
  mine: false,
  grantedTo: ['executor'],
  ...over,
})


const edit = async (name: string) => {
  const all = await listEngineTools()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><ToolEditor tool={all.find((one) => one.name === name)!} /></QueryClientProvider>)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(listEngineTools).mockResolvedValue([tool(), tool({ name: 'jq_query', mine: true, grantedTo: [] })])
})

describe('the tools a person can edit', () => {

  it('offers to save your own copy of a built-in', async () => {
    await edit('count_lines')

    expect(screen.getByText(/Your own copy of count_lines/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete my copy' })).not.toBeInTheDocument()
  })

  it('saves the command and what it needs', async () => {
    vi.mocked(saveEngineTool).mockResolvedValue({ tool: tool({ mine: true }), rebuilding: [], failed: [] })
    await edit('jq_query')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saveEngineTool).toHaveBeenCalledWith(expect.objectContaining({
      command: 'rg --count {pattern}',
      needs: ['jq'],
    })))
  })

  it('is named among what signing out would lose while it holds edits not saved, and no more once they are saved', async () => {
    vi.mocked(saveEngineTool).mockResolvedValue({ tool: tool({ mine: true }), rebuilding: ['executor'], failed: [] })
    await edit('jq_query')
    expect(unsavedNow()).toEqual([])
    const command = screen.getByLabelText('Command it runs in the workspace')
    await userEvent.type(command, ' .')
    expect(unsavedNow()).toEqual(['jq_query'])
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/executor is rebuilding a workspace/)).toBeInTheDocument()
    expect(unsavedNow()).toEqual([])
    await userEvent.type(command, '/')
    expect(unsavedNow()).toEqual(['jq_query'])
  })

  it('saves a tool stored before the two flags were required, saying false rather than nothing', async () => {
    const stored = { ...tool({ name: 'json_query', mine: true, grantedTo: ['executor'] }) } as Partial<EngineTool>
    delete stored.idempotent
    delete stored.openWorld
    vi.mocked(listEngineTools).mockResolvedValue([stored as EngineTool])
    vi.mocked(saveEngineTool).mockResolvedValue({ tool: stored as EngineTool, rebuilding: ['executor'], failed: [] })
    await edit('json_query')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saveEngineTool).toHaveBeenCalledWith(expect.objectContaining({
      idempotent: false,
      openWorld: false,
    })))
  })

  it('asks whether a tool that writes can destroy something, and saves the answer', async () => {
    vi.mocked(listEngineTools).mockResolvedValue([tool({ name: 'wipe_cache', effect: 'write', mine: true })])
    vi.mocked(saveEngineTool).mockResolvedValue({ tool: tool({ mine: true }), rebuilding: [], failed: [] })
    await edit('wipe_cache')
    const question = screen.getByRole('combobox', { name: 'Can it destroy or overwrite something' })
    expect(question).toHaveValue('')
    await userEvent.selectOptions(question, 'yes')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saveEngineTool).toHaveBeenCalledWith(expect.objectContaining({ effect: 'write', destructive: true })))
  })

  it('does not ask a tool that only reads, and drops the answer when a tool stops writing', async () => {
    vi.mocked(listEngineTools).mockResolvedValue([tool({ name: 'wipe_cache', effect: 'write', destructive: true, mine: true })])
    vi.mocked(saveEngineTool).mockResolvedValue({ tool: tool({ mine: true }), rebuilding: [], failed: [] })
    await edit('wipe_cache')
    await userEvent.selectOptions(screen.getByDisplayValue(/write — changes things/), 'read')
    expect(screen.queryByRole('combobox', { name: 'Can it destroy or overwrite something' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saveEngineTool).toHaveBeenCalled())
    expect(vi.mocked(saveEngineTool).mock.calls[0]![0]).not.toHaveProperty('destructive')
  })

  it('says which agents are rebuilding a workspace to get it', async () => {
    vi.mocked(saveEngineTool).mockResolvedValue({ tool: tool({ mine: true }), rebuilding: ['executor', 'judge'], failed: [] })
    await edit('jq_query')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText(/executor, judge are rebuilding a workspace/)).toBeInTheDocument()
  })

  it('says when a workspace could not start building, and keeps the editor open on it', async () => {
    vi.mocked(saveEngineTool).mockResolvedValue({
      tool: tool({ mine: true }),
      rebuilding: [],
      failed: [{ agent: 'executor', detail: 'Could not find the image registry (gitea-http in gitea)' }],
    })
    await edit('jq_query')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText(/executor's workspace could not start building/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
  })

  it('names what it needs from the dependencies, and drops one', async () => {
    await edit('jq_query')
    expect(screen.getByText('jq')).toBeInTheDocument()

    await userEvent.selectOptions(screen.getByLabelText('Add to workspace dependencies it needs'), 'koala-e2e')
    await userEvent.click(screen.getByRole('button', { name: 'Stop needing jq' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(vi.mocked(saveEngineTool).mock.calls[0]![0]).toMatchObject({ name: 'jq_query', needs: ['koala-e2e'] }))
  })

  it('will not save a command that fills in an argument the tool does not take', async () => {
    await edit('jq_query')
    await userEvent.clear(screen.getByLabelText('Command it runs in the workspace'))
    await userEvent.type(screen.getByLabelText('Command it runs in the workspace'), 'rg {{nowhere}')

    expect(screen.getByText('the command fills in {nowhere}, which is not an argument')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(saveEngineTool).not.toHaveBeenCalled()
  })

  it('says every reason a tool was not saved, and keeps what was written', async () => {
    vi.mocked(saveEngineTool).mockRejectedValueOnce(refused(400, { error: 'That tool cannot be saved.', problems: ['nothing installs rg'] }))
    await edit('jq_query')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('That tool cannot be saved.')).toBeInTheDocument()
    expect(screen.getByText('nothing installs rg')).toBeInTheDocument()
    expect(screen.getByLabelText('Command it runs in the workspace')).toHaveValue('rg --count {pattern}')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('closes under the name it was saved by, and under none when nothing was saved', async () => {
    const onClose = vi.fn()
    vi.mocked(saveEngineTool).mockImplementation(async (saved) => ({ tool: saved as EngineTool, rebuilding: [], failed: [] }))
    render(<Queried><ToolEditor tool={tool({ name: 'jq_query', mine: true })} onClose={onClose} /></Queried>)
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenLastCalledWith(undefined)

    const name = screen.getByLabelText('Name the model calls it by')
    await userEvent.clear(name)
    await userEvent.type(name, 'count_every_line')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onClose).toHaveBeenLastCalledWith('count_every_line'))
  })

  it('closes under the name it was saved by after telling who is rebuilding', async () => {
    const onClose = vi.fn()
    vi.mocked(saveEngineTool).mockImplementation(async (saved) => ({ tool: saved as EngineTool, rebuilding: ['executor'], failed: [] }))
    render(<Queried><ToolEditor tool={tool({ name: 'jq_query', mine: true })} onClose={onClose} /></Queried>)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/executor is rebuilding a workspace/)).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledWith('jq_query')
  })

  it('says why a copy could not be deleted', async () => {
    vi.mocked(deleteEngineTool).mockRejectedValueOnce(refused(409, { error: 'executor still holds it.' }))
    await edit('jq_query')
    await userEvent.click(screen.getByRole('button', { name: 'Delete my copy' }))
    expect(await screen.findByText('executor still holds it.')).toBeInTheDocument()
  })

  it('only offers to delete a tool of your own', async () => {
    await edit('jq_query')
    await userEvent.click(screen.getByRole('button', { name: 'Delete my copy' }))

    await waitFor(() => expect(deleteEngineTool).toHaveBeenCalledWith('jq_query'))
  })

})

describe('what a blank tool starts as', () => {
  it('runs in the workspace, takes nothing and installs nothing yet', () => {
    expect(blankTool('count_words')).toMatchObject({
      name: 'count_words',
      binding: 'environment',
      parameters: { type: 'object', properties: {} },
      needs: [],
      mine: true,
    })
  })
})

describe('the blanks in a command', () => {
  it('names each one once', () => {
    expect(blanksIn('rg {pattern} {path} {pattern}')).toEqual(['pattern', 'path'])
  })

  it('complains only about blanks that are not arguments', () => {
    expect(commandProblems('rg {pattern} {path}', ['pattern'])).toEqual([
      'the command fills in {path}, which is not an argument',
    ])
  })

})
