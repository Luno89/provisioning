import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { SESSION_CHANGED } from '@koala/engine-core/socket-again'
import { api } from '../../../api/client'
import { answered } from '../../../test/axios-answers'
import { Queried } from '../../../test/queried'
import { socketHandlers } from '../../../test/socket-events'
import { useSessionChanged } from './useSessionChanged'

vi.mock('../stores/socket', () => import('../../../test/socket-events'))
vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get'))

const get = vi.mocked(api.get)
const bo = { id: 'bo', email: 'bo@example.com', permissions: {} }
const ann = { id: 'ann', email: 'ann@example.com', permissions: { use: true } }

const onAPage = () => {
  const intents = { signedIn: vi.fn(), failed: vi.fn() }
  return { ...intents, ...renderHook(() => useSessionChanged(intents), { wrapper: Queried }) }
}
const told = () => { socketHandlers.get(SESSION_CHANGED)!() }

beforeEach(() => { vi.resetAllMocks(); socketHandlers.clear() })

describe('a page told its session changed elsewhere', () => {
  it('shows who the session holds now, and nobody once it holds nobody', async () => {
    const page = onAPage()
    expect(get).not.toHaveBeenCalled()
    get.mockResolvedValueOnce({ data: bo })
    told()
    await waitFor(() => expect(page.signedIn.mock.calls).toEqual([[bo]]))
    get.mockRejectedValueOnce(answered(401, { error: 'Sign in first' }))
    told()
    await waitFor(() => expect(page.signedIn.mock.calls).toEqual([[bo], [null]]))
    expect(page.failed).not.toHaveBeenCalled()
  })

  it('is told why when the Koala could not say who is signed in, and signs nobody out', async () => {
    const page = onAPage()
    const failure = answered(500, { error: 'Something went wrong on our side' })
    get.mockRejectedValueOnce(failure)
    told()
    await waitFor(() => expect(page.failed).toHaveBeenCalledWith(failure))
    expect(page.signedIn).not.toHaveBeenCalled()
  })

  it('takes the answer to the latest change, never a slower one to a change before it', async () => {
    const page = onAPage()
    let late = (_answer: { data: unknown }): void => undefined
    get.mockReturnValueOnce(new Promise((resolve) => { late = resolve })).mockResolvedValueOnce({ data: ann }).mockRejectedValueOnce(answered(401, { error: 'Sign in first' }))
    told()
    told()
    await waitFor(() => expect(page.signedIn).toHaveBeenCalledWith(ann))
    late({ data: bo })
    told()
    await waitFor(() => expect(page.signedIn).toHaveBeenCalledWith(null))
    expect(page.signedIn.mock.calls).toEqual([[ann], [null]])
  })
})
