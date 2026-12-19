import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reconnectsAfterRefusal, tryAgainAfter, tryAgainAfterRefusal, UNCHECKED_FIRST_MS } from './socket-reconnect'

const refusedForNow = () => Object.assign(new Error('the session could not be checked; try again'), { data: { tryAgain: true } })

function fakeSocket() {
  const listeners = new Map<string, Array<(payload?: unknown) => void>>()
  const connect = vi.fn()
  return {
    connect,
    on: (event: string, listener: (payload?: unknown) => void) => { listeners.set(event, [...(listeners.get(event) ?? []), listener]) },
    say: (event: string, payload?: unknown) => { for (const listener of listeners.get(event) ?? []) listener(payload) },
  }
}

describe('a connection the server refused only for now', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('is opened again on the shared backoff, each wait longer, never before half of it, and from the first wait again once it connects', async () => {
    const socket = fakeSocket()
    reconnectsAfterRefusal(socket)
    socket.say('connect_error', refusedForNow())
    await vi.advanceTimersByTimeAsync(UNCHECKED_FIRST_MS / 2 - 1)
    expect(socket.connect).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(UNCHECKED_FIRST_MS / 2 + 1)
    expect(socket.connect).toHaveBeenCalledOnce()

    socket.say('connect_error', refusedForNow())
    await vi.advanceTimersByTimeAsync(UNCHECKED_FIRST_MS - 1)
    expect(socket.connect).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(UNCHECKED_FIRST_MS + 1)
    expect(socket.connect).toHaveBeenCalledTimes(2)

    socket.say('connect')
    socket.say('connect_error', refusedForNow())
    await vi.advanceTimersByTimeAsync(UNCHECKED_FIRST_MS)
    expect(socket.connect).toHaveBeenCalledTimes(3)
  })

  it('is left closed when the server refused it for good', async () => {
    const socket = fakeSocket()
    reconnectsAfterRefusal(socket)
    socket.say('connect_error', new Error('Unauthorized'))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(socket.connect).not.toHaveBeenCalled()
  })
})

describe('a connection the server closed', () => {
  it('is opened again once, carrying whatever session the browser holds now, since the server closes a connection when its session ends', () => {
    expect(tryAgainAfter('io server disconnect')).toBe(true)
  })

  it('is left to the client\'s own reconnecting for anything else, and stays closed when the page closed it', () => {
    expect(tryAgainAfter('transport close')).toBe(false)
    expect(tryAgainAfter('io client disconnect')).toBe(false)
  })
})

describe('a connection the server refused', () => {
  it('is tried again when the server could not check its session', () => {
    expect(tryAgainAfterRefusal(Object.assign(new Error('the session could not be checked; try again'), { data: { tryAgain: true } }))).toBe(true)
  })

  it('stays refused when the session is not one, or the refusal says nothing', () => {
    expect(tryAgainAfterRefusal(new Error('Unauthorized'))).toBe(false)
    expect(tryAgainAfterRefusal(Object.assign(new Error('x'), { data: { tryAgain: 'yes' } }))).toBe(false)
    expect(tryAgainAfterRefusal(undefined)).toBe(false)
  })
})
