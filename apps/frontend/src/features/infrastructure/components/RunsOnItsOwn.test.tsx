import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { RunsOnItsOwn } from './RunsOnItsOwn'
import * as runningApi from '../api/running'
import { Queried } from '../../../test/queried'
import { saysItCouldNotRead } from '../../../test/read-failed'
import { refused as refusedWith } from '../../../test/refused'

vi.mock('../api/running', async (orig) => ({
  ...(await orig<typeof runningApi>()),
  getRunning: vi.fn(),
  pauseBench: vi.fn(async (paused: boolean) => ({ paused })),
  pauseKeeper: vi.fn(async (paused: boolean) => ({ paused, held: 0 })),
}))

vi.mock('../../checks/api', async (orig) => (await import('../../../test/mocked-module')).withResolved(orig as () => Promise<typeof import('../../checks/api')>, {
  getBench: { settings: { enabled: false, idleMinutes: 15, fullEveryHours: 24 }, state: { benched: {} } },
}))

const show = () => render(<Queried><RunsOnItsOwn /></Queried>)
const refused = (error: string) => refusedWith(503, { error })
const row = async (title: string) => within((await screen.findByText(title, { selector: 'div' })).closest('li')!)

describe('what runs on its own, on Agents', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(runningApi.getRunning).mockResolvedValue({
      items: [{ workflowId: 'check-run-b1', kind: 'bench', title: 'The bench, checking Koala: 14 of 22 checks', since: '2026-12-28T09:00:00.000Z', opens: { kind: 'checks', id: 'b1' }, cancel: { via: 'check' } }],
      bench: { paused: false },
      keeper: { paused: true, held: 2 },
    })
  })

  it('lists the checks and memory keeping under Runs on its own, each with its state and the checks with their schedule', async () => {
    show()
    expect(await screen.findByRole('region', { name: 'Runs on its own' })).toBeInTheDocument()
    const checks = await row('Checks')
    const keeping = await row('Memory keeping')
    expect(checks.getByText('Running.', { exact: false })).toBeInTheDocument()
    expect(keeping.getByText('Paused.', { exact: false })).toBeInTheDocument()
    expect(keeping.getByText(/2 are held now/)).toBeInTheDocument()
    expect(checks.getByText(/A run of the checks is going now; cancel it where Koala lists what is running to stop it too/)).toBeInTheDocument()
    expect(await checks.findByLabelText('Idle minutes before the bench runs')).toHaveValue(15)
  })

  it('pauses the checks and resumes memory keeping', async () => {
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Pause the checks' }))
    await waitFor(() => expect(runningApi.pauseBench).toHaveBeenCalledWith(true, expect.anything()))
    fireEvent.click(screen.getByRole('button', { name: 'Resume memory keeping' }))
    await waitFor(() => expect(runningApi.pauseKeeper).toHaveBeenCalledWith(false, expect.anything()))
  })

  it('says why the checks or memory keeping could not be paused or resumed', async () => {
    vi.mocked(runningApi.pauseBench).mockRejectedValueOnce(refused('the bench schedule could not be saved: the database is not answering'))
    vi.mocked(runningApi.pauseKeeper).mockRejectedValueOnce(refused('the memory keeper did not answer'))
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Pause the checks' }))
    expect(await screen.findByText('the bench schedule could not be saved: the database is not answering')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Resume memory keeping' }))
    expect(await screen.findByText('the memory keeper did not answer')).toBeInTheDocument()
  })

  it('says once for each that it waits for a model, with what to do, and what memory keeping holds meanwhile', async () => {
    const noModel = 'No models available. Deploy a vLLM or TabbyAPI app, or register an OpenAI-compatible endpoint.'
    vi.mocked(runningApi.getRunning).mockResolvedValue({ items: [], bench: { paused: false, waitsForModel: noModel }, keeper: { paused: false, held: 3, waitsForModel: noModel } })
    show()
    expect((await row('Checks')).getByText('Waits for a model.', { exact: false })).toBeInTheDocument()
    expect((await row('Memory keeping')).getByText('Waits for a model.', { exact: false })).toBeInTheDocument()
    expect(screen.getByText(`It starts no checks until one is there. ${noModel}`)).toBeInTheDocument()
    expect(screen.getByText(`It holds 3 to read, in order, and reads them once a model is there. ${noModel}`)).toBeInTheDocument()
  })

  it('says why their state could not be read, rather than that they run, and shows it once Try again reads it', async () => {
    vi.mocked(runningApi.getRunning).mockRejectedValueOnce(refused('Temporal is not answering since 09:14: connection refused')).mockResolvedValue({ items: [], bench: { paused: false }, keeper: { paused: false, held: 0 } })
    show()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pause the checks' })).toBeNull()
    await saysItCouldNotRead('running work', 'Temporal is not answering since 09:14: connection refused', () => screen.findByRole('button', { name: 'Pause the checks' }))
  })
})
