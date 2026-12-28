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

describe('trying a procedure from the Studio', () => {
  it('runs it as the agent picked, asking for what that agent needs', async () => {
    const onStarted = vi.fn()
    render(<RunPanel procedure={starterProcedure('mine', 'Mine')} blockedBecause={undefined} runs={[]} activeRunId={undefined} traces={[]} replayAt={undefined} onStarted={onStarted} onPickRun={vi.fn()} onReplay={vi.fn()} onCheckProposed={vi.fn()} />, { wrapper: Queried })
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
