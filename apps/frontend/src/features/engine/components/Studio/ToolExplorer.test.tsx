import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ToolExplorer from './ToolExplorer'
import { failingReads } from '../../../../test/read-failed'

const params = vi.hoisted(() => ({ name: undefined as string | undefined, part: undefined as string | undefined }))
const { seen, stub, went } = await vi.hoisted(() => import('../../../../test/stubbed'))

vi.mock('@tanstack/react-router', async () => (await import('../../../../test/explorer-router')).explorerRouter(params, went))
vi.mock('./ToolEditor', () => stub('editor'))
vi.mock('../../../checks/components/CheckList', () => stub('checks'))
vi.mock('../../../checks/components/Coverage', () => stub('coverage'))
vi.mock('../../../checks/components/ToolNotesPanel', () => stub('learned'))
vi.mock('../../../checks/shared', async () => {
  const { switchableRead: read } = await import('../../../../test/read-failed')
  return { useScenarios: read('scenarios', []), useLevel2Runs: read('runs', []), useToolNotes: read('notes', [{ id: 'n1', tool: 'write_file', status: 'active', title: 'n1', text: 'n1', createdAt: 'a', updatedAt: 'a' }, { id: 'n2', tool: 'get_logs', status: 'trial', title: 'n2', text: 'n2', createdAt: 'a', updatedAt: 'a' }]) }
})

const tool = (name: string, binding: string, effect: string, grantedTo: string[] = []) => ({ name, summary: `${name} does it`, binding, effect, grantedTo, mine: false })
vi.mock('../../api/workspaceDependencies', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/workspaceDependencies')>()),
  useDependencies: () => ({ isPending: false, isError: false, error: null, data: [{ name: 'jq', summary: 'jq.', provides: ['jq'], install: [], mine: false, script: false, usedBy: { tools: [], servers: [], dependencies: [], steps: [], trees: [] } }] }),
}))

vi.mock('./shared', () => ({
  errorMessage: (err: unknown) => String(err),
  useMcpCatalogue: () => ({ isPending: false, isError: false, error: null, data: { servers: [], templates: [] } }),
  useEngineTools: () => ({ isPending: false, isError: false, data: [
    tool('write_file', 'environment', 'write', ['koala', 'executor']), tool('get_logs', 'platform', 'read'), tool('propose_plan', 'platform', 'propose'), tool('fetch_web_page', 'network', 'read'),
  ] }),
  useAgents: () => ({ data: [{ slug: 'koala' }, { slug: 'executor' }] }),
  useProcedureList: () => ({ data: { procedures: [], unreadable: [] } }),
}))

beforeEach(() => {
  seen.props = {}
  failingReads.clear()
  went.mockClear()
  params.name = undefined
  params.part = undefined
})

const tree = () => within(screen.getByRole('complementary', { name: 'Tools' }))

describe('the tools explorer', () => {
  it('groups tools by what they act on and how far they go', () => {
    render(<ToolExplorer />)
    for (const title of ['Work in the workspace', 'Reach the web', 'Look things up', 'Propose and ask you']) expect(tree().getByText(title)).toBeInTheDocument()
    for (const folder of ['Tools', 'Dependencies']) expect(tree().getByRole('button', { name: new RegExp(`^${folder}`) })).toBeInTheDocument()
    expect(tree().queryByText('Change things on the platform')).toBeNull()
  })

  it('opens a tool on who holds it, and each part on its own', () => {
    params.name = 'write_file'
    render(<ToolExplorer />)
    expect(screen.getByText('executor', { selector: 'a' })).toHaveAttribute('href', '/agents/agent/executor')

    params.part = 'definition'
    render(<ToolExplorer />)
    expect(seen.props.editor).toMatchObject({ tool: { name: 'write_file' } })

    params.part = 'checks'
    render(<ToolExplorer />)
    expect(seen.props.checks).toMatchObject({ scope: { tool: 'write_file' }, agents: ['koala', 'executor'] })

    params.part = 'learned'
    render(<ToolExplorer />)
    expect(seen.props.learned).toEqual({ scope: { tool: 'write_file' } })
  })

  it('says at a glance what was learned about using it', () => {
    params.name = 'write_file'
    params.part = undefined
    render(<ToolExplorer />)
    expect(screen.getByText('1 live')).toBeInTheDocument()
  })

  it('claims nothing at a glance about its checks or what was learned when they could not be read', () => {
    failingReads.add('runs').add('notes')
    params.name = 'write_file'
    render(<ToolExplorer />)
    for (const notice of screen.getAllByRole('alert')) expect(notice).toHaveTextContent('Koala could not read its check runs: Request failed with status code 502')
    expect(screen.queryByText('no checks yet')).toBeNull()
    expect(screen.queryByText('1 live')).toBeNull()
    expect(screen.getAllByText('could not be read')).toHaveLength(2)
  })

  it('starts a new tool from a name, in the shape a tool has to have', async () => {
    render(<ToolExplorer />)
    await userEvent.click(screen.getByRole('button', { name: 'New tool' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Name of the new tool' }), 'Count Words{Enter}')
    expect(seen.props.editor).toMatchObject({ tool: { name: 'count_words', mine: true } })
  })

  it('opens the new tool under the name it was saved by, and goes back to what was open when it is closed unsaved', async () => {
    const start = async () => {
      await userEvent.click(screen.getByRole('button', { name: 'New tool' }))
      await userEvent.type(screen.getByRole('textbox', { name: 'Name of the new tool' }), 'Count Words{Enter}')
    }
    const close = (saved?: string) => act(() => { (seen.props.editor!.onClose as (saved?: string) => void)(saved) })
    render(<ToolExplorer />)
    await start()
    close()
    expect(screen.queryByTestId('editor')).toBeNull()
    expect(went).not.toHaveBeenCalled()

    await start()
    close('count_every_word')
    expect(screen.queryByTestId('editor')).toBeNull()
    expect(went).toHaveBeenCalledWith({ to: '/agents/tools/$name', params: { name: 'count_every_word' } })
  })

  it('goes back to the tools once a copy is deleted', () => {
    params.name = 'write_file'
    params.part = 'definition'
    render(<ToolExplorer />)
    act(() => { (seen.props.editor!.onDeleted as () => void)() })
    expect(went).toHaveBeenCalledWith({ to: '/agents/tools' })
  })
})
