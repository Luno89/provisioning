import { describe, it, expect, vi, beforeEach } from 'vitest'
import { io } from 'socket.io-client'
import { disconnectShared, getSocket, onRefused, pauseShared, reconnectSocket } from './socket'

beforeEach(() => { disconnectShared() })

describe('the shared socket before anyone signs in', () => {
  it('is made without connecting, so a signed-out page never asks the server for a socket it would refuse', () => {
    const socket = { connected: false, connect: vi.fn(), on: vi.fn(), off: vi.fn(), disconnect: vi.fn() }
    vi.mocked(io).mockReturnValueOnce(socket as never)

    getSocket()

    expect(vi.mocked(io).mock.lastCall?.[1]).toMatchObject({ autoConnect: false })
    expect(socket.connect).not.toHaveBeenCalled()
  })
})

describe('the shared socket after signing in', () => {
  it('connects once someone is signed in', () => {
    const socket = { connected: false, connect: vi.fn(), on: vi.fn(), off: vi.fn(), disconnect: vi.fn() }
    vi.mocked(io).mockReturnValueOnce(socket as never)

    reconnectSocket()

    expect(socket.connect).toHaveBeenCalledTimes(1)
  })

  it('leaves a live connection alone', () => {
    const socket = { connected: true, connect: vi.fn(), on: vi.fn(), off: vi.fn(), disconnect: vi.fn() }
    vi.mocked(io).mockReturnValueOnce(socket as never)

    reconnectSocket()

    expect(socket.connect).not.toHaveBeenCalled()
  })
})

describe('the shared socket while its person signs out', () => {
  it('pauses on its own, keeping the same socket and what listens on it, so it can be taken up again if the sign-out fails', () => {
    const socket = { connected: true, connect: vi.fn(), on: vi.fn(), off: vi.fn(), disconnect: vi.fn() }
    vi.mocked(io).mockReturnValueOnce(socket as never)
    const before = getSocket()

    pauseShared()
    socket.connected = false

    expect(socket.disconnect).toHaveBeenCalledTimes(1)
    expect(getSocket()).toBe(before)
    reconnectSocket()
    expect(socket.connect).toHaveBeenCalledTimes(1)
  })
})

describe('the shared socket refused at its door', () => {
  const refusedWith = (err: unknown) => {
    const handlers = new Map<string, (arg: unknown) => void>()
    const socket = { connected: false, connect: vi.fn(), on: vi.fn((event: string, handler: (arg: unknown) => void) => { handlers.set(event, handler) }), off: vi.fn(), disconnect: vi.fn() }
    vi.mocked(io).mockReturnValueOnce(socket as never)
    const heard: string[] = []
    const stop = onRefused(() => heard.push('refused'))
    getSocket()
    handlers.get('connect_error')!(err)
    stop()
    return heard
  }

  it('tells whoever listens when the server refuses it for good, as once the person was signed out elsewhere', () => {
    expect(refusedWith(new Error('Unauthorized'))).toEqual(['refused'])
  })

  it('says nothing when the server refuses it only for now', () => {
    expect(refusedWith(Object.assign(new Error('the session could not be checked'), { data: { tryAgain: true } }))).toEqual([])
  })
})
