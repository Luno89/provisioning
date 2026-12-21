import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ComparePanel from './ComparePanel'
import type { Level2Run, Scenario, ScenarioResult } from '../api'

vi.mock('../api', async () => {
  const actual = await vi.importActual<typeof import('../api')>('../api')
  return { ...actual, listLevel2Runs: vi.fn(), listScenarios: vi.fn(), compareCheckRuns: vi.fn() }
})

const { listLevel2Runs, listScenarios, compareCheckRuns } = await import('../api')

const check = (id: string, agent: string): Scenario => ({ id, name: id, describe: '', agent, procedure: { id: 'turn-check' }, input: { message: 'go' }, turn: true, expect: { chooses: { tool: 'read_procedure' } } })
const result = (scenarioId: string) => ({ scenarioId, name: scenarioId, passed: true } as ScenarioResult)
const run = (id: string, over: Partial<Level2Run> = {}): Level2Run => ({
  id, state: 'done', startedAt: '2026-10-08T09:00:00.000Z', scenarios: ['turn-reads'], finished: 1, results: [result('turn-reads')], ...over,
})

const show = (scope?: { agent: string }) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ComparePanel scope={scope} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(listScenarios).mockResolvedValue([check('turn-reads', 'agent-builder'), check('turn-claims', 'executor')])
})

describe('comparing two check runs when Koala cannot read them', () => {
  it.each([
    ['check runs', () => vi.mocked(listLevel2Runs)],
    ['checks', () => vi.mocked(listScenarios)],
  ] as const)('says it could not read its %s rather than that fewer than two runs finished', async (what, read) => {
    vi.mocked(listLevel2Runs).mockResolvedValue([run('run-1')])
    read().mockRejectedValueOnce(new Error('Request failed with status code 500'))
    show()
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent(`Koala could not read its ${what}: Request failed with status code 500`)
    expect(screen.queryByText(/two finished runs/)).toBeNull()
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(/two finished runs/)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says it could not compare the two runs with Try again', async () => {
    vi.mocked(listLevel2Runs).mockResolvedValue([run('after'), run('before')])
    vi.mocked(compareCheckRuns).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockReturnValue(new Promise(() => undefined))
    show()
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its comparison of the two runs: Request failed with status code 500')
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Working out what changed…')).toBeInTheDocument()
  })
})

describe('comparing two check runs', () => {
  it('says there is nothing to compare until two runs have finished', async () => {
    vi.mocked(listLevel2Runs).mockResolvedValue([run('run-1')])
    show()

    expect(await screen.findByText(/two finished runs/)).toBeInTheDocument()
    expect(compareCheckRuns).not.toHaveBeenCalled()
  })

  it('compares the two most recent finished runs and shows what moved, counting repeats', async () => {
    vi.mocked(listLevel2Runs).mockResolvedValue([run('after', { modelLabel: 'Tabbyapi-Production' }), run('before', { modelLabel: 'Some other model' })])
    vi.mocked(compareCheckRuns).mockResolvedValue({
      before: 'before',
      after: 'after',
      differences: [{ what: 'model', before: 'Some other model', after: 'Tabbyapi-Production' }],
      checks: [{ id: 'turn-reads', name: 'agent-builder: read by name', before: { passed: 1, attempts: 3 }, after: { passed: 3, attempts: 3 }, change: 0.6667 }],
      tools: [{ tool: 'read_procedure', before: { passed: 1, attempts: 3 }, after: { passed: 3, attempts: 3 }, change: 0.6667 }],
    })
    show()

    await waitFor(() => expect(compareCheckRuns).toHaveBeenCalledWith('before', 'after'))
    expect((await screen.findAllByText('Tabbyapi-Production')).length).toBeGreaterThan(0)
    expect(screen.getByText('agent-builder: read by name')).toBeInTheDocument()
    expect(screen.getAllByText('+67%')).toHaveLength(2)
    expect(screen.getAllByText('1/3 → 3/3')).toHaveLength(2)
  })

  it('offers only finished runs that include a check of the page it is on', async () => {
    vi.mocked(listLevel2Runs).mockResolvedValue([
      run('running-one', { state: 'running' }),
      run('builder-only'),
      run('executor-one', { scenarios: ['turn-claims'], results: [result('turn-claims')] }),
    ])
    show({ agent: 'executor' })

    await screen.findByText(/two finished runs/)
    expect(compareCheckRuns).not.toHaveBeenCalled()
  })
})
