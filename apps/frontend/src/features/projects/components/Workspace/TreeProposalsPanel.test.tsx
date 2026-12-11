import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ActionProposal, PlanProposal } from '@koala/harness-types'
import { TreeProposalsPanel } from './TreeProposalsPanel.js'
import * as plansApi from '../../api/plans.js'
import * as actionsApi from '../../../engine/api/actions'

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
