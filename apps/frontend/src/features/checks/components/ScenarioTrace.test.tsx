import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import ScenarioTrace from './ScenarioTrace'
import { koalaQueryClient } from '../../platform/lib/query-client'
import { answered } from '../../../test/axios-answers'
import * as checksApi from '../api'
import * as proceduresApi from '../../engine/api/procedures'
import * as engineApi from '../../engine/api/engine'
import type { ScenarioResult } from '../api'

vi.mock('../api', async (importOriginal) => (await import('../../../test/mocked-module')).withMocked(importOriginal<typeof checksApi>, 'getCheckProcedure'))
vi.mock('../../engine/api/procedures', async (importOriginal) => (await import('../../../test/mocked-module')).withMocked(importOriginal<typeof proceduresApi>, 'getProcedure'))
vi.mock('../../engine/api/engine', async (importOriginal) => (await import('../../../test/mocked-module')).withMocked(importOriginal<typeof engineApi>, 'listRunTraces', 'listExtensions'))

const result = { scenarioId: 'turn-reads', name: 'turn-reads', passed: false, runId: 'run-1', procedure: { id: 'turn-check' } } as ScenarioResult

const show = () => render(
  <QueryClientProvider client={koalaQueryClient()}>
    <ScenarioTrace result={result} />
  </QueryClientProvider>,
)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(engineApi.listRunTraces).mockResolvedValue([])
  vi.mocked(engineApi.listExtensions).mockResolvedValue([])
})

describe('the trace of a check\'s scenario', () => {
  it('asks the check for its own procedure when the stored one is gone, and says it is not here when the check has none either', async () => {
    vi.mocked(proceduresApi.getProcedure).mockRejectedValue(answered(404, { error: 'No procedure turn-check' }))
    vi.mocked(checksApi.getCheckProcedure).mockRejectedValue(answered(404, { error: 'No procedure for turn-reads' }))
    show()

    expect(await screen.findByText('The procedure "turn-check" is not here any more, so its canvas cannot be shown.')).toBeInTheDocument()
    expect(checksApi.getCheckProcedure).toHaveBeenCalledWith('turn-reads')
  })

  it('says it could not read the stored procedure rather than that it is gone, asks the check for none, and draws it once Try again reads it', async () => {
    vi.mocked(proceduresApi.getProcedure).mockRejectedValueOnce(answered(500, { error: 'the store did not answer' })).mockReturnValue(new Promise(() => undefined))
    show()

    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its procedure turn-check: the store did not answer')
    expect(screen.queryByText(/is not here any more/)).toBeNull()
    expect(checksApi.getCheckProcedure).not.toHaveBeenCalled()
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Opening turn-check…')).toBeInTheDocument()
    expect(proceduresApi.getProcedure).toHaveBeenCalledTimes(2)
  })

  it('says it could not read the check\'s own procedure rather than that it is gone', async () => {
    vi.mocked(proceduresApi.getProcedure).mockRejectedValue(answered(404, { error: 'No procedure turn-check' }))
    vi.mocked(checksApi.getCheckProcedure).mockRejectedValue(answered(503, { error: 'the checks did not answer' }))
    show()

    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its procedure turn-check: the checks did not answer')
    expect(screen.queryByText(/is not here any more/)).toBeNull()
  })

  it('says it could not read the trace rather than that nothing was recorded, and lists it once Try again reads it', async () => {
    vi.mocked(proceduresApi.getProcedure).mockReturnValue(new Promise(() => undefined))
    vi.mocked(engineApi.listRunTraces).mockRejectedValueOnce(answered(500, { error: 'the traces did not answer' }))
    show()

    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its trace: the traces did not answer')
    expect(screen.queryByText('Nothing was recorded for this scenario.')).toBeNull()
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Nothing was recorded for this scenario.')).toBeInTheDocument()
  })

  it('says it could not read the platform\'s operations with Try again rather than only that the canvas cannot be drawn', async () => {
    vi.mocked(proceduresApi.getProcedure).mockReturnValue(new Promise(() => undefined))
    vi.mocked(engineApi.listExtensions).mockRejectedValueOnce(answered(500, { error: 'the engine did not answer' }))
    show()

    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its platform\'s operations: the engine did not answer')
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('never asks the check for its procedure while the stored one may still come', async () => {
    vi.mocked(proceduresApi.getProcedure).mockReturnValue(new Promise(() => undefined))
    show()

    expect(await screen.findByText('Nothing was recorded for this scenario.')).toBeInTheDocument()
    expect(screen.getByText('Opening turn-check…')).toBeInTheDocument()
    expect(checksApi.getCheckProcedure).not.toHaveBeenCalled()
  })
})
