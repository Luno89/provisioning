import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askWhoIsSignedIn, WHO_FIRST_MS } from './who-is-signed-in'
import { answered, unanswered } from '../../../test/axios-answers'

const LONG_AFTER_ANY_WAIT_MS = 10 * 60_000

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

const told = () => ({ answered: vi.fn(), failed: vi.fn() })

describe('asking who is signed in', () => {
  it('hands on who it is, or that nobody is', async () => {
    const said = told()
    askWhoIsSignedIn(async () => null, said)
    await vi.advanceTimersByTimeAsync(0)
    expect(said.answered).toHaveBeenCalledWith(null)
    expect(said.failed).not.toHaveBeenCalled()
  })

  it('says why at once when the server refused or failed, and never asks again by itself', async () => {
    for (const failure of [answered(500, { error: 'Something went wrong on our side', errorId: 'e-1' }), answered(429, { error: 'Too many tries' }), answered(400, { error: 'Bad request' })]) {
      const said = told()
      const ask = vi.fn(async () => { throw failure })
      askWhoIsSignedIn(ask, said)
      await vi.advanceTimersByTimeAsync(LONG_AFTER_ANY_WAIT_MS)
      expect(ask).toHaveBeenCalledOnce()
      expect(said.failed).toHaveBeenCalledOnce()
      expect(said.failed.mock.calls[0]![0]).toBe(failure)
    }
  })

  it('waits out a server it cannot reach on the shared backoff, never before its first wait, and hands on the answer once it comes', async () => {
    const said = told()
    let reachable = false
    const ask = vi.fn(async () => { if (!reachable) throw unanswered(); return null })
    askWhoIsSignedIn(ask, said)
    await vi.advanceTimersByTimeAsync(0)
    expect(ask).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(WHO_FIRST_MS / 2 - 1)
    expect(ask).toHaveBeenCalledOnce()
    reachable = true
    await vi.advanceTimersByTimeAsync(LONG_AFTER_ANY_WAIT_MS)
    expect(ask).toHaveBeenCalledTimes(2)
    expect(said.answered).toHaveBeenCalledWith(null)
    expect(said.failed).not.toHaveBeenCalled()
  })

  it('stops waiting when the page stops asking', async () => {
    const said = told()
    const ask = vi.fn(async () => { throw unanswered() })
    const stop = askWhoIsSignedIn(ask, said)
    await vi.advanceTimersByTimeAsync(0)
    stop()
    await vi.advanceTimersByTimeAsync(LONG_AFTER_ANY_WAIT_MS)
    expect(ask).toHaveBeenCalledOnce()
    expect(said.answered).not.toHaveBeenCalled()
  })
})
