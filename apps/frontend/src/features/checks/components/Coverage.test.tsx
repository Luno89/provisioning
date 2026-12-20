import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import Coverage from './Coverage'
import type { Scenario } from '../api'

vi.mock('../api', async () => {
  const actual = await vi.importActual<typeof import('../api')>('../api')
  return { ...actual, getCoverage: vi.fn(), listScenarios: vi.fn(), listLevel2Runs: vi.fn() }
})

const { getCoverage, listScenarios, listLevel2Runs } = await import('../api')

const turnCheck = { id: 'turn-reads', name: 'Reads first', describe: '', agent: 'executor', procedure: { id: 'turn-check' }, input: { message: 'go' }, expect: { chooses: { tool: 'read' } }, turn: { messages: [] } } as unknown as Scenario

const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <Coverage scope={{ tool: 'read' }} />
  </QueryClientProvider>,
)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getCoverage).mockResolvedValue([])
  vi.mocked(listScenarios).mockResolvedValue([turnCheck])
  vi.mocked(listLevel2Runs).mockResolvedValue([])
})

describe('what is covered when Koala cannot read it', () => {
  it.each([
    ['coverage', () => vi.mocked(getCoverage), /every tool it touches is checked/],
    ['checks', () => vi.mocked(listScenarios), /No turn check expects a model to choose it/],
    ['check runs', () => vi.mocked(listLevel2Runs), /has not run yet/],
  ] as const)('says it could not read its %s rather than what it would claim without them, and says it once Try again reads them', async (what, read, claim) => {
    read().mockRejectedValueOnce(new Error('Request failed with status code 500'))
    show()
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent(`Koala could not read its ${what}: Request failed with status code 500`)
    expect(screen.queryByText(claim)).toBeNull()
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Nothing — every tool it touches is checked, and every failure it declares is provoked.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
