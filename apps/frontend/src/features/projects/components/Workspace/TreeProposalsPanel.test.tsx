import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ActionProposal, PlanProposal } from '@koala/harness-types'
import { TreeProposalsPanel } from './TreeProposalsPanel.js'
import * as plansApi from '../../api/plans.js'
import * as actionsApi from '../../../engine/api/actions'
import * as secretRequestsApi from '../../api/secret-requests.js'
import * as egressApi from '../../../infrastructure/api/egress'

vi.mock('../../api/plans.js', async (importOriginal) => ({
  ...(await importOriginal<typeof plansApi>()),
  listTreePlans: vi.fn(),
  approvePlan: vi.fn(),
  rejectPlan: vi.fn(),
}))

vi.mock('../../../engine/api/actions', async (importOriginal) => ({
  ...(await importOriginal<typeof actionsApi>()),
  listTreeActions: vi.fn(async () => []),
  applyAction: vi.fn(),
  rejectAction: vi.fn(),
}))

vi.mock('../../api/secret-requests.js', async (importOriginal) => ({
  ...(await importOriginal<typeof secretRequestsApi>()),
  listTreeSecretRequests: vi.fn(async () => []),
}))

vi.mock('../../../infrastructure/api/egress', async (importOriginal) => ({
  ...(await importOriginal<typeof egressApi>()),
  listEgressRequests: vi.fn(async () => []),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}))

const leafProposal = (over: Partial<PlanProposal> = {}): PlanProposal => ({
  id: 'p1', ownerId: 'u', status: 'proposed', createdAt: 'now', updatedAt: 'now',
  leafPlan: { treeId: 't1', leafId: 'l1', leafTitle: 'Serve it', mode: 'replan', why: 'w', brief: 'b', tasks: [] },
  ...over,
})

const renderPanel = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <TreeProposalsPanel treeId="t1" />
  </QueryClientProvider>,
)

describe('TreeProposalsPanel', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('shows the tree\'s open plans, leaf and growth alike, and approves one', async () => {
    vi.mocked(plansApi.listTreePlans).mockResolvedValue([
      leafProposal(),
      leafProposal({ id: 'old', status: 'adopted' }),
      leafProposal({ id: 'tree-plan', leafPlan: undefined, plan: { treeId: 't1', planDoc: '# Grow it', branches: [] } }),
    ])
    vi.mocked(plansApi.approvePlan).mockResolvedValue(leafProposal({ status: 'adopting' }))
    renderPanel()

    expect(await screen.findByText('Replan “Serve it”')).toBeTruthy()
    expect(screen.getAllByTestId('plan-proposal')).toHaveLength(2)
    fireEvent.click(screen.getAllByText('Approve')[0]!)
    await waitFor(() => expect(plansApi.approvePlan).toHaveBeenCalledWith('p1'))
    expect(plansApi.listTreePlans).toHaveBeenCalledWith('t1')
  })

  it('says so when nothing waits', async () => {
    vi.mocked(plansApi.listTreePlans).mockResolvedValue([])
    renderPanel()
    expect(await screen.findByText('Nothing waits for you.')).toBeTruthy()
  })

  const failure500 = new Error('Request failed with status code 500')
  it.each([
    ['plans', () => vi.mocked(plansApi.listTreePlans).mockRejectedValueOnce(failure500)],
    ['proposed changes', () => vi.mocked(actionsApi.listTreeActions).mockRejectedValueOnce(failure500)],
    ['secret requests', () => vi.mocked(secretRequestsApi.listTreeSecretRequests).mockRejectedValueOnce(failure500)],
    ['internet access requests', () => vi.mocked(egressApi.listEgressRequests).mockRejectedValueOnce(failure500)],
  ] as const)('says it could not read its %s rather than that nothing waits, and stops once it answers again', async (what, fail) => {
    vi.mocked(plansApi.listTreePlans).mockResolvedValue([])
    fail()
    renderPanel()
    const failure = await screen.findByRole('alert')
    expect(failure).toHaveTextContent(`Koala could not read its ${what}: Request failed with status code 500`)
    expect(screen.queryByText('Nothing waits for you.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Nothing waits for you.')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says it could not read what waits even where an empty panel says nothing', async () => {
    vi.mocked(plansApi.listTreePlans).mockRejectedValueOnce(new Error('Request failed with status code 503'))
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TreeProposalsPanel treeId="t1" quietWhenEmpty />
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its plans: Request failed with status code 503')
  })

  it('refreshes the conversation that proposed it, so its card stops asking', async () => {
    vi.mocked(plansApi.listTreePlans).mockResolvedValue([leafProposal()])
    vi.mocked(plansApi.approvePlan).mockResolvedValue(leafProposal({ status: 'adopting' }))
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(plansApi.planKeys.forConversation('conv-1'), [leafProposal()])
    render(<QueryClientProvider client={qc}><TreeProposalsPanel treeId="t1" /></QueryClientProvider>)

    fireEvent.click(await screen.findByText('Approve'))
    await waitFor(() => expect(qc.getQueryState(plansApi.planKeys.forConversation('conv-1'))?.isInvalidated).toBe(true))
  })
})

describe('TreeProposalsPanel — a change Koala proposes for the tree', () => {
  const action = (over: Partial<ActionProposal> = {}): ActionProposal => ({
    id: 'a1', ownerId: 'u', kind: 'deploy_project', summary: 'deploy billing from build b1', detail: ['Project: billing'], params: {}, status: 'proposed', createdAt: 'x', updatedAt: 'x', ...over,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(plansApi.listTreePlans).mockResolvedValue([])
  })

  it('applies it, and shows it as Koala now has it, failed with why, when applying it failed', async () => {
    vi.mocked(actionsApi.listTreeActions).mockResolvedValueOnce([action()]).mockResolvedValue([action({ status: 'failed', reason: 'the build b1 is gone' })])
    vi.mocked(actionsApi.applyAction).mockRejectedValue(Object.assign(new Error('Request failed with status code 409'), { response: { status: 409, data: { error: 'the build b1 is gone' } } }))
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(actionsApi.applyAction).toHaveBeenCalledWith('a1'))
    expect((await screen.findAllByText(/the build b1 is gone/)).length).toBeGreaterThan(0)
    await waitFor(() => expect(actionsApi.listTreeActions).toHaveBeenCalledTimes(2))
  })

  it('rejects it, and it stops asking', async () => {
    vi.mocked(actionsApi.listTreeActions).mockResolvedValueOnce([action()]).mockResolvedValue([action({ status: 'rejected' })])
    vi.mocked(actionsApi.rejectAction).mockResolvedValue(action({ status: 'rejected' }))
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Reject' }))
    expect(await screen.findByText('Nothing waits for you.')).toBeTruthy()
    expect(actionsApi.rejectAction).toHaveBeenCalledWith('a1')
  })
})
