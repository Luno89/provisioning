import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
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

  it('never asks the check for its procedure while the stored one may still come', async () => {
    vi.mocked(proceduresApi.getProcedure).mockReturnValue(new Promise(() => undefined))
    show()

    expect(await screen.findByText('Nothing was recorded for this scenario.')).toBeInTheDocument()
    expect(screen.getByText('Opening turn-check…')).toBeInTheDocument()
    expect(checksApi.getCheckProcedure).not.toHaveBeenCalled()
  })
})
