import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkSourceContext, localWorkSourceFor, type WorkSource } from '../../lib/work-source'
import { WorkedBy } from './WorkedBy'

vi.mock('./StoryRun', () => ({ default: ({ run, turnId }: { run: { runId: string }; turnId: string }) => <p data-testid="drawn-run">{run.runId} in {turnId}</p> }))

const TURN = 'grove-run-t1~a1'
const workedBy = vi.fn<WorkSource['getWorkedBy']>()
const treeRun = vi.fn<WorkSource['getTreeRun']>()
const ownRun = vi.fn<WorkSource['readRunsUnder']>(async () => ({ entries: [{ turnId: TURN, seq: 1, at: 't0', events: [{ type: 'run.started', runId: TURN, at: 't0', agentId: 'grove', loopId: 'grove-run' }] }], through: 1 }))

const shown = (owner: boolean) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <WorkSourceContext.Provider value={{
      ...localWorkSourceFor(owner), getWorkedBy: workedBy, getTreeRun: treeRun,
      readRunsUnder: ownRun,
    }}>
      <WorkedBy treeId="t1" />
    </WorkSourceContext.Provider>
  </QueryClientProvider>,
)

beforeEach(() => {
  workedBy.mockReset().mockResolvedValue({ kind: 'An API', agent: { slug: 'grower', name: 'Grower' }, procedure: { id: 'ann-grows', name: 'Ann grows' } })
  treeRun.mockReset().mockResolvedValue({ state: 'running', startedAt: 't', turnId: TURN })
})

describe('what a project is worked by', () => {
  it('names the kind, the agent and its procedure, which its owner opens to edit', async () => {
    shown(true)
    expect(await screen.findByTestId('worked-by')).toHaveTextContent('Worked by Grower with Ann grows, the way An API is worked')
    expect(screen.getByRole('link', { name: 'Ann grows' })).toHaveAttribute('href', '#/agents/procedures/ann-grows')
  })

  it('shows someone else on the project the steps its latest run worked by, and no way to the editor', async () => {
    shown(false)
    expect(await screen.findByTestId('worked-by')).toHaveTextContent('Worked by Grower with Ann grows')
    expect(screen.queryByRole('link')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'See its steps' }))
    expect(await screen.findByTestId('drawn-run')).toHaveTextContent(`${TURN} in ${TURN}`)
    expect(ownRun).toHaveBeenCalledWith(TURN, 0, TURN, true)
  })

  it('says there are no steps to show before it is first worked', async () => {
    treeRun.mockResolvedValue({ state: 'none' })
    shown(false)
    fireEvent.click(await screen.findByRole('button', { name: 'See its steps' }))
    expect(await screen.findByText('It has not been worked yet. The steps show here once it is.')).toBeInTheDocument()
  })

  it('names an agent that is gone as gone', async () => {
    workedBy.mockResolvedValue({ kind: 'An API', agent: { slug: 'retired' } })
    shown(true)
    expect(await screen.findByTestId('worked-by')).toHaveTextContent('Worked by retired, an agent that is not here any more')
  })

  it('says it could not read it, with Try again, rather than showing nothing', async () => {
    workedBy.mockRejectedValueOnce(new Error('Request failed with status code 502'))
    shown(true)
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its way of working: Request failed with status code 502')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId('worked-by')).toBeInTheDocument()
  })
})
