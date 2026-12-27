import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { machineChoiceId } from '@koala/agent-engine/procedure'
import { api } from '../../api/client'
import { Queried } from '../../test/queried'
import { useMachineChoiceLabels } from './api'

vi.mock('../../api/client', async (importOriginal) => (await import('../../test/mocked-api')).mockedApi(importOriginal, 'get'))

const get = vi.mocked(api.get)
const ON_DESK = machineChoiceId({ deviceId: 'desk', agent: 'antigravity' })
const ON_A_GONE_ONE = machineChoiceId({ deviceId: 'sold', agent: 'goose' })
const desk = { id: 'desk', name: 'Desk', rootDir: '/koala', createdAt: '2026-01-01T00:00:00.000Z', online: true, agents: [{ id: 'antigravity', title: 'Antigravity' }], manualAgents: [], agentSignIns: {} }

const labels = (ids: string[]) => renderHook(() => useMachineChoiceLabels(ids), { wrapper: Queried }).result

beforeEach(() => { vi.resetAllMocks() })

describe('what a page calls the machines a project\'s agents were put on', () => {
  it('names the agent and the machine, says when the machine is gone, and leaves a model to be named as one', async () => {
    get.mockResolvedValue({ data: [desk] })
    const read = labels([ON_DESK, ON_A_GONE_ONE, 'tabby'])
    await waitFor(() => expect(read.current.labelOf(ON_DESK)).toBe('Antigravity · Desk'))
    expect(read.current.labelOf(ON_A_GONE_ONE)).toBe('goose · a machine that is gone')
    expect(read.current.labelOf('tabby')).toBeUndefined()
  })

  it('does not ask for the machines when nothing was put on one', () => {
    const read = labels(['tabby'])
    expect(get).not.toHaveBeenCalled()
    expect(read.current.unread).toBeUndefined()
  })

  it('says the machines could not be read rather than that one is gone, and names them once they are', async () => {
    get.mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValueOnce({ data: [desk] })
    const read = labels([ON_DESK])
    await waitFor(() => expect(read.current.unread).toMatchObject({ what: 'machines', error: new Error('Request failed with status code 502') }))
    expect(read.current.labelOf(ON_DESK)).toBeUndefined()
    act(() => { read.current.unread!.retry() })
    await waitFor(() => expect(read.current.labelOf(ON_DESK)).toBe('Antigravity · Desk'))
    expect(read.current.unread).toBeUndefined()
  })
})
