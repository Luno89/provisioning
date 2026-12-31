import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import McpServerExplorer from './McpServerExplorer'
import { PLACE_TITLES } from './mcp-server-forms'
import { unsavedNow } from '../../../platform'

const params = vi.hoisted(() => ({ id: undefined as string | undefined, part: undefined as string | undefined }))
const calls = vi.hoisted(() => ({ add: [] as unknown[], save: [] as unknown[], capture: [] as unknown[], agent: [] as unknown[], remove: [] as unknown[], added: undefined as ((server: { id: string }) => void) | undefined, removed: undefined as (() => void) | undefined }))
const went = vi.hoisted(() => vi.fn())

vi.mock('@tanstack/react-router', async () => (await import('../../../../test/explorer-router')).explorerRouter(params, went))

const RUNS = { where: 'workspace' as const, needs: ['playwright'], start: 'playwright-mcp', port: 8931 }
const SERVERS = [
  {
    id: 'p1', name: 'playwright', runs: RUNS, omit: ['browser_take_screenshot'], status: { state: 'captured', tools: 2 }, createdAt: 't', updatedAt: 't',
    captured: { instructions: 'Snapshot first.', tools: [
      { name: 'browser_snapshot', description: 'Read the page.', annotations: { readOnlyHint: true } },
      { name: 'browser_click', description: 'Click.', inputSchema: { type: 'object', properties: { ref: { type: 'string' } } } },
      { name: 'browser_take_screenshot', description: 'Picture.' },
    ], at: '2026-10-12T10:00:00Z' },
  },
  { id: 'd1', name: 'docs', runs: { where: 'hosted' as const, url: 'http://docs.test/mcp' }, status: { state: 'failed', why: 'connection refused' }, createdAt: 't', updatedAt: 't' },
  { id: 'c1', name: 'browser', runs: { ...RUNS, port: 8932 }, status: { state: 'capturing' }, createdAt: 't', updatedAt: 't' },
  { id: 'h1', name: 'search', runs: { where: 'hosted' as const, url: 'http://search.test/mcp' }, status: { state: 'capturing' }, createdAt: 't', updatedAt: 't' },
]

vi.mock('../../api/workspaceDependencies', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/workspaceDependencies')>()),
  useDependencies: () => ({ isPending: false, isError: false, error: null, data: [{ name: 'jq', summary: 'jq.', provides: ['jq'], install: [], mine: false, script: false, usedBy: { tools: [], servers: [], dependencies: [], steps: [], trees: [] } }] }),
}))

vi.mock('../../../checks/shared', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../checks/shared')>()), useScenarios: () => ({ data: [] }), useLevel2Runs: () => ({ data: [] }) }))

vi.mock('./shared', () => {
  const mutation = (into: unknown[]) => ({ mutate: (value: unknown) => { into.push(value) }, isPending: false, error: null })
  return {
    errorMessage: (err: unknown) => String(err),
    useMcpCatalogue: () => ({ isPending: false, isError: false, data: { servers: SERVERS, templates: [{ id: 'playwright', name: 'playwright', summary: 'A headless browser.', runs: RUNS, added: true }] } }),
    useAddMcpServer: (onAdded: (server: { id: string }) => void) => { calls.added = onAdded; return mutation(calls.add) },
    useSaveMcpServer: () => mutation(calls.save),
    useCaptureMcpServer: () => mutation(calls.capture),
    useRemoveMcpServer: (onRemoved: () => void) => { calls.removed = onRemoved; return mutation(calls.remove) },
    useSaveAgent: () => mutation(calls.agent),
    useAgents: () => ({ data: [{ slug: 'executor', tools: [], servers: ['playwright'] }, { slug: 'koala', tools: [], servers: [] }] }),
    useEngineTools: () => ({ isPending: false, isError: false, error: null, data: [] }),
  }
})

beforeEach(() => {
  params.id = undefined
  params.part = undefined
  calls.add = []
  calls.save = []
  calls.capture = []
  calls.agent = []
  calls.remove = []
  went.mockClear()
})

describe('the MCP servers explorer', () => {
  it('groups servers by where they run, and adds a known one or one at an address', async () => {
    render(<McpServerExplorer />)
    const tree = within(screen.getByRole('complementary', { name: 'Tools' }))
    expect(tree.getByRole('button', { name: /^MCP Servers/ })).toBeInTheDocument()
    expect(tree.getByText('Run in the workspace')).toBeInTheDocument()
    expect(tree.getByText('Hosted at an address')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Add another' }))
    expect(calls.add).toEqual([{ template: 'playwright' }])

    await userEvent.type(screen.getByRole('textbox', { name: 'Server name' }), 'wiki')
    await userEvent.type(screen.getByRole('textbox', { name: 'Server address' }), 'http://wiki.test/mcp')
    await userEvent.click(screen.getByRole('button', { name: 'Add and capture' }))
    expect(calls.add[1]).toEqual({ name: 'wiki', runs: { where: 'hosted', url: 'http://wiki.test/mcp' } })
  })

  it('adds one that runs in the workspace with the languages it needs, and opens it once it is added', async () => {
    render(<McpServerExplorer />)
    await userEvent.click(screen.getByRole('button', { name: 'New tool' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Name of the new tool' }), 'notes{Enter}')
    expect(screen.getByRole('textbox', { name: 'Server name' })).toHaveValue('notes')
    await userEvent.click(screen.getByRole('button', { name: PLACE_TITLES.workspace }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Start command' }), 'notes-server')
    await userEvent.type(screen.getByRole('textbox', { name: 'Languages' }), 'node, python')
    await userEvent.click(screen.getByRole('button', { name: 'Add and capture' }))
    expect(calls.add).toEqual([{ name: 'notes', runs: { where: 'workspace', needs: [], start: 'notes-server', port: 8931, languages: ['node', 'python'] } }])
    act(() => calls.added!({ id: 'n1' }))
    expect(went).toHaveBeenCalledWith({ to: '/agents/mcp-servers/$id', params: { id: 'n1' } })
  })

  it('goes back to the servers once one is removed, after asking', async () => {
    params.id = 'p1'
    params.part = 'runs'
    render(<McpServerExplorer />)
    await userEvent.click(screen.getByRole('button', { name: 'Remove…' }))
    expect(calls.remove).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(calls.remove).toEqual(['p1'])
    expect(went).not.toHaveBeenCalled()
    act(() => calls.removed!())
    expect(went).toHaveBeenCalledWith({ to: '/agents/mcp-servers' })
  })

  it('opens a server on what it says about itself and who holds it, and gives it to an agent', async () => {
    params.id = 'p1'
    render(<McpServerExplorer />)
    expect(screen.getByText(/Snapshot first\./)).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'executor' })).toBeChecked()
    await userEvent.click(screen.getByRole('checkbox', { name: 'koala' }))
    expect(calls.agent).toEqual([expect.objectContaining({ slug: 'koala', servers: ['playwright'] })])
    await userEvent.click(screen.getByRole('button', { name: /Capture again/ }))
    expect(calls.capture).toEqual(['p1'])
  })

  it('says why a capture failed', () => {
    params.id = 'd1'
    render(<McpServerExplorer />)
    expect(screen.getByRole('alert')).toHaveTextContent('connection refused')
  })

  it('says a server run in the workspace is built before it is asked while it is captured, and one at an address is only asked', () => {
    params.id = 'c1'
    const workspace = render(<McpServerExplorer />)
    expect(screen.getByText(/^Being captured/)).toHaveTextContent('Being captured: its image is built (minutes, the first time), then it is started and asked. Its tools are offered once it answers.')
    workspace.unmount()
    params.id = 'h1'
    render(<McpServerExplorer />)
    expect(screen.getByText(/^Being captured/)).toHaveTextContent(/^Being captured\. Its tools are offered once it answers\.$/)
  })

  it('lets the person choose which tools to offer and say what each really does', async () => {
    params.id = 'p1'
    params.part = 'tools'
    render(<McpServerExplorer />)
    expect(screen.getByRole('checkbox', { name: 'Offer browser_take_screenshot' })).not.toBeChecked()
    expect(screen.getByText('takes ref')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('checkbox', { name: 'Offer browser_click' }))
    expect(calls.save).toEqual([{ offer: null, omit: ['browser_take_screenshot', 'browser_click'] }])

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'What browser_click does' }), 'safe-write')
    expect(calls.save[1]).toEqual({ tools: { browser_click: { kind: 'safe-write' } } })
  })

  it('saves the note written beside a tool as that tool\'s, once the person asks', async () => {
    params.id = 'p1'
    params.part = 'tools'
    render(<McpServerExplorer />)
    expect(screen.queryByRole('button', { name: 'Save note' })).toBeNull()
    await userEvent.type(screen.getAllByRole('textbox', { name: 'Note for the model' })[1]!, 'Read before a click.')
    expect(calls.save).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }))
    expect(calls.save).toEqual([{ tools: { browser_click: { note: 'Read before a click.' } } }])
  })

  it('is named among what signing out would lose while its notes, or a note beside a tool, are written and not saved', async () => {
    params.id = 'p1'
    params.part = 'notes'
    const written = render(<McpServerExplorer />)
    expect(unsavedNow()).toEqual([])
    await userEvent.type(screen.getByRole('textbox', { name: 'Notes' }), 'Snapshot first.')
    expect(unsavedNow()).toEqual(['the notes of playwright'])
    written.unmount()
    params.part = 'tools'
    render(<McpServerExplorer />)
    expect(unsavedNow()).toEqual([])
    await userEvent.type(screen.getAllByRole('textbox', { name: 'Note for the model' })[0]!, 'Read before a click.')
    expect(unsavedNow()).toEqual(['the note beside browser_snapshot'])
  })
})
