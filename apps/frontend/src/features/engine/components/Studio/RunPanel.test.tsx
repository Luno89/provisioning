import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { api } from '../../../../api/client'
import { Queried } from '../../../../test/queried'
import { starterProcedure } from '../../lib/procedure-drafts'
import RunPanel from './RunPanel'

vi.mock('../../../../api/client', async (importOriginal) => (await import('../../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post'))
vi.mock('./shared', async (orig) => ({ ...(await orig<typeof import('./shared')>()), useStudioContext: () => ({ catalogue: [] }) }))
vi.mock('../../../models/components/ModelSelector/ModelSelector', () => ({ default: () => null }))

const engineAgent = (slug: string, name: string, loop: string, needs: string) => ({
  slug, name, description: '', loop, tools: [], canDelegateTo: [], mine: false,
  inputs: { type: 'object', properties: { [needs]: { type: 'string' } }, required: [needs] },
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(api.get).mockResolvedValue({ data: [engineAgent('koala', 'Koala', 'tool-rounds', 'message'), engineAgent('research', 'Research', 'mine', 'question'), engineAgent('builder', 'Builder', 'delivery', 'goal')] })
  vi.mocked(api.post).mockResolvedValue({ data: { runId: 'run-1' } })
})

describe('what a run used', () => {
  const used = { procedure: { id: 'mine', name: 'p3', number: 3 }, agent: { id: 'research', name: 'a2', number: 2 }, agents: [{ id: 'koala', name: 'k1', number: 1 }], tools: [], servers: [] }
  const panel = (shown: object | undefined) => {
    const [onOpenProcedure, onOpenAgent] = [vi.fn(), vi.fn()]
    render(<RunPanel procedure={starterProcedure('mine', 'Mine')} blockedBecause={undefined} runs={[]} activeRunId="run-1" traces={[]} replayAt={undefined} onStarted={vi.fn()} onPickRun={vi.fn()} onReplay={vi.fn()} onCheckProposed={vi.fn()} used={shown as never} onOpenProcedure={onOpenProcedure} onOpenAgent={onOpenAgent} />, { wrapper: Queried })
    return { onOpenProcedure, onOpenAgent }
  }

  it('names the versions of the procedure, the agent and those it may hand work to, each opening exactly that one', () => {
    const { onOpenProcedure, onOpenAgent } = panel(used)
    expect(screen.getByLabelText('What this run used')).toHaveTextContent('This run used procedure v3, agent research v2. It could hand work to koala v1.')
    fireEvent.click(screen.getByRole('button', { name: 'procedure v3' }))
    expect(onOpenProcedure).toHaveBeenCalledWith('p3')
    fireEvent.click(screen.getByRole('button', { name: 'agent research v2' }))
    fireEvent.click(screen.getByRole('button', { name: 'koala v1' }))
    expect(onOpenAgent.mock.calls).toEqual([['research', 'a2'], ['koala', 'k1']])
  })

  it('says when what it used was never saved under a number, and still opens it', () => {
    const { onOpenAgent } = panel({ ...used, agent: { id: 'research', name: 'as-shipped' }, agents: [] })
    expect(screen.getByLabelText('What this run used')).toHaveTextContent('This run used procedure v3, agent research (never saved under a number).')
    fireEvent.click(screen.getByRole('button', { name: 'agent research (never saved under a number)' }))
    expect(onOpenAgent).toHaveBeenCalledWith('research', 'as-shipped')
  })

  it('says nothing before a run has used anything', () => {
    panel(undefined)
    expect(screen.queryByLabelText('What this run used')).toBeNull()
  })
})

describe('trying a procedure from the Studio', () => {
  it('runs it as the agent picked, asking for what that agent needs', async () => {
    const onStarted = vi.fn()
    render(<RunPanel procedure={starterProcedure('mine', 'Mine')} blockedBecause={undefined} runs={[]} activeRunId={undefined} traces={[]} replayAt={undefined} onStarted={onStarted} onPickRun={vi.fn()} onReplay={vi.fn()} onCheckProposed={vi.fn()} used={undefined} onOpenProcedure={vi.fn()} onOpenAgent={vi.fn()} />, { wrapper: Queried })
    await waitFor(() => expect(screen.getByLabelText('Run as agent')).toHaveValue('research'))
    expect(screen.getByLabelText('Run message')).toHaveAttribute('placeholder', 'What do you want to know?')

    fireEvent.change(screen.getByLabelText('Run as agent'), { target: { value: 'builder' } })
    expect(screen.getByLabelText('Run message')).toHaveAttribute('placeholder', 'What do you want built?')
    fireEvent.change(screen.getByLabelText('Run message'), { target: { value: ' a shop ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))

    await waitFor(() => expect(onStarted).toHaveBeenCalledWith('run-1'))
    expect(api.post).toHaveBeenCalledWith('/engine/runs', { agent: 'builder', message: 'a shop', inputs: { goal: 'a shop' }, procedure: 'mine' })
  })
})
