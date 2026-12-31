import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import DefinitionHistory from './DefinitionHistory'
import DeletedDefinitions from './DeletedDefinitions'
import { Queried } from '../../../../test/queried'
import { saysItCouldNotRead } from '../../../../test/read-failed'
import type { VersionView } from '../../api/definition-versions'

vi.mock('../../api/definition-versions', async () => ({
  ...(await vi.importActual<typeof import('../../api/definition-versions')>('../../api/definition-versions')),
  listVersions: vi.fn(),
  openVersion: vi.fn(),
  compareVersions: vi.fn(),
}))
vi.mock('../../api/procedures', async () => ({
  ...(await vi.importActual<typeof import('../../api/procedures')>('../../api/procedures')),
  restoreProcedure: vi.fn(),
}))
vi.mock('../../api/agents', async () => ({
  ...(await vi.importActual<typeof import('../../api/agents')>('../../api/agents')),
  restoreAgent: vi.fn(),
}))

const versions = await import('../../api/definition-versions')
const procedures = await import('../../api/procedures')
const agents = await import('../../api/agents')

const BUILT_IN = 'b'.repeat(64)
const OLD = '1'.repeat(64)
const NEW = '2'.repeat(64)

const SAVED: VersionView[] = [
  { number: 7, name: NEW, at: '2026-12-29T10:00:00.000Z', by: { kind: 'agent', agent: 'agent-builder', runId: 'r-1' }, from: OLD, changed: ['Added the step "Check"', 'Added 1 wire'] },
  { number: 6, name: OLD, at: '2026-12-28T10:00:00.000Z', by: { kind: 'person', id: 'u1' }, from: BUILT_IN, changed: [] },
]

const show = (over: Partial<Parameters<typeof DefinitionHistory>[0]> = {}) =>
  render(<Queried><DefinitionHistory kind="procedure" id="triage" current={NEW} {...over} /></Queried>)

const row = async (number: number) => (await screen.findByText(`Version ${number}`)).closest('li')!

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(versions.listVersions).mockResolvedValue(SAVED)
  vi.mocked(versions.compareVersions).mockResolvedValue({ before: { number: 6, name: OLD, text: 'one\nold' }, after: { number: 7, name: NEW, text: 'one\nnew' }, changed: ['Added the step "Check"'] })
  vi.mocked(versions.openVersion).mockResolvedValue({ name: OLD, version: SAVED[1]!, contents: { id: 'triage', name: 'Triage as it was' } })
})

describe('the history of a procedure or an agent', () => {
  it('lists every version with who saved it, when, and what changed, the one in use marked', async () => {
    show()
    const newest = await row(7)
    expect(newest).toHaveTextContent('in use now')
    expect(newest).toHaveTextContent('Koala, as agent-builder')
    expect(newest).toHaveTextContent(new Date('2026-12-29T10:00:00.000Z').toLocaleString())
    expect(newest).toHaveTextContent('Added the step "Check"')
    const older = await row(6)
    expect(older).toHaveTextContent('You')
    expect(older).toHaveTextContent('Saved with nothing changed')
    expect(within(newest).queryByRole('button', { name: 'Restore version 7' })).toBeNull()
  })

  it('shows what one version changed, in words and line by line', async () => {
    show()
    await userEvent.click(within(await row(7)).getByRole('button', { name: 'What changed in version 7' }))
    const lines = await screen.findByLabelText('What is different, line by line')
    expect(versions.compareVersions).toHaveBeenCalledWith('procedure', 'triage', '6', '7')
    expect(lines).toHaveTextContent('+ new')
    expect(lines).toHaveTextContent('− old')
  })

  it('compares the first copy with the built-in it came from, which has no number of its own', async () => {
    show()
    await userEvent.click(within(await row(6)).getByRole('button', { name: 'What changed in version 6' }))
    await waitFor(() => expect(versions.compareVersions).toHaveBeenCalledWith('procedure', 'triage', BUILT_IN, '6'))
  })

  it('compares any two versions the person picks', async () => {
    show()
    await row(7)
    await userEvent.selectOptions(screen.getByLabelText('Compare'), '7')
    await userEvent.selectOptions(screen.getByLabelText('with'), '6')
    await userEvent.click(screen.getByRole('button', { name: 'Show the difference' }))
    await waitFor(() => expect(versions.compareVersions).toHaveBeenCalledWith('procedure', 'triage', '7', '6'))
  })

  it('opens the whole of one version', async () => {
    show()
    await userEvent.click(within(await row(6)).getByRole('button', { name: 'Open version 6' }))
    expect(await screen.findByLabelText('Version 6, whole')).toHaveTextContent('Triage as it was')
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByLabelText('Version 6, whole')).toBeNull()
    expect(await row(6)).toBeInTheDocument()
  })

  it('opens on what a run used, though that was never saved as a numbered version', async () => {
    vi.mocked(versions.openVersion).mockResolvedValue({ name: BUILT_IN, contents: { id: 'triage', name: 'As the run had it' } })
    show({ open: BUILT_IN })
    expect(await screen.findByLabelText('What the run used, never saved under a number, whole')).toHaveTextContent('As the run had it')
    expect(versions.openVersion).toHaveBeenCalledWith('procedure', 'triage', BUILT_IN)
  })

  it('restores an old version as a new one, from the version in use, and says which it became', async () => {
    vi.mocked(procedures.restoreProcedure).mockResolvedValue({ saved: true, procedure: { version: '8' } as never, contentName: OLD, problems: [] })
    show()
    await userEvent.click(within(await row(6)).getByRole('button', { name: 'Restore version 6' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Version 6 is back, saved as version 8')
    expect(procedures.restoreProcedure).toHaveBeenCalledWith('triage', '6', NEW)
  })

  it('says why a restore was refused, and what does not hold together', async () => {
    vi.mocked(procedures.restoreProcedure).mockResolvedValue({ saved: false, problems: [{ severity: 'error', message: 'There is no operation "gone"' } as never] })
    show()
    await userEvent.click(within(await row(6)).getByRole('button', { name: 'Restore version 6' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('There is no operation "gone"')
  })

  it('restores an agent the same way, and says what the server refused', async () => {
    vi.mocked(agents.restoreAgent).mockRejectedValue(Object.assign(new Error('409'), { response: { status: 409, data: { error: 'This agent was saved again since', since: [] } } }))
    show({ kind: 'agent', id: 'helper' })
    await userEvent.click(within(await row(6)).getByRole('button', { name: 'Restore version 6' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This agent was saved again since')
    expect(agents.restoreAgent).toHaveBeenCalledWith('helper', '6', NEW)
  })

  it('will not restore over unsaved edits, and says so', async () => {
    show({ blockedBecause: 'Save or undo your edits first' })
    const restore = within(await row(6)).getByRole('button', { name: 'Restore version 6' })
    expect(restore).toBeDisabled()
    expect(restore).toHaveAttribute('title', 'Save or undo your edits first')
  })

  it('says a built-in nobody changed has no versions of its own', async () => {
    vi.mocked(versions.listVersions).mockResolvedValue([])
    show()
    expect(await screen.findByText(/Nothing was saved yet/)).toBeInTheDocument()
  })

  it('says it could not read the versions rather than that there are none', async () => {
    vi.mocked(versions.listVersions).mockRejectedValueOnce(new Error('Request failed with status code 503'))
    show()
    await saysItCouldNotRead('versions', 'Request failed with status code 503', () => screen.findByText('Version 7'))
  })
})

describe('what was deleted but is still kept', () => {
  it('lists nothing when nothing was deleted', () => {
    const { container } = render(<Queried><DeletedDefinitions kind="procedure" deleted={[]} /></Queried>)
    expect(container).toBeEmptyDOMElement()
  })

  it('names each one and opens its versions to restore from, with nothing it would replace', async () => {
    vi.mocked(procedures.restoreProcedure).mockResolvedValue({ saved: true, procedure: { version: '8' } as never, contentName: NEW, problems: [] })
    render(<Queried><DeletedDefinitions kind="procedure" deleted={[{ id: 'triage', last: 7, at: '2026-12-29T10:00:00.000Z' }]} /></Queried>)
    await userEvent.click(screen.getByRole('button', { name: 'Show the versions of triage' }))
    await userEvent.click(within(await row(7)).getByRole('button', { name: 'Restore version 7' }))
    await waitFor(() => expect(procedures.restoreProcedure).toHaveBeenCalledWith('triage', '7', undefined))
  })
})
