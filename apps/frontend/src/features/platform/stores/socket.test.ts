import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { io } from 'socket.io-client'
import { disconnectShared, followConnection, getSocket, onRefused, pauseShared, reconnectSocket, sayNow, useLogSocket } from './socket'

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

describe('what a page says of itself on the shared socket', () => {
  it('is said only while connected, since what is true now would be old by the time a lost connection is back', () => {
    const socket = { connected: false, connect: vi.fn(), on: vi.fn(), off: vi.fn(), disconnect: vi.fn(), emit: vi.fn() }
    vi.mocked(io).mockReturnValueOnce(socket as never)

    sayNow('say-typing', { typing: true })
    expect(socket.emit).not.toHaveBeenCalled()
    socket.connected = true
    sayNow('say-typing', { typing: false })

    expect(socket.emit.mock.calls).toEqual([['say-typing', { typing: false }]])
  })

  it('can be said again each time the connection comes back, until the page stops following it', () => {
    const listening = new Map<string, Set<() => void>>()
    const of = (event: string) => listening.get(event) ?? new Set<() => void>()
    const socket = {
      connected: true, connect: vi.fn(), disconnect: vi.fn(),
      on: (event: string, listener: () => void) => { listening.set(event, of(event).add(listener)) },
      off: (event: string, listener: () => void) => { of(event).delete(listener) },
    }
    vi.mocked(io).mockReturnValueOnce(socket as never)
    const heard: string[] = []
    const happens = (event: string) => { for (const listener of of(event)) listener() }

    const stop = followConnection({ connected: () => heard.push('connected'), dropped: () => heard.push('dropped') })
    happens('disconnect')
    happens('connect')
    stop()
    happens('disconnect')
    happens('connect')

    expect(heard).toEqual(['dropped', 'connected'])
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

describe('a log followed while its person signs out', () => {
  const aLog = () => ({ connected: true, connect: vi.fn(), on: vi.fn(), off: vi.fn(), disconnect: vi.fn(), emit: vi.fn(), io: { on: vi.fn(), off: vi.fn() } })

  it('is let go, and is joined again and read afresh once they are still signed in, but not after it was closed', () => {
    const log = aLog()
    vi.mocked(io).mockReturnValueOnce(log as never)
    const reloaded = vi.fn()
    const hook = renderHook(() => useLogSocket({ room: 'app-1', onChunk: () => undefined, onReconnect: reloaded }))
    const joins = () => log.emit.mock.calls.filter(([event]) => event === 'join-room')
    expect(joins()).toEqual([['join-room', 'app-1']])

    vi.mocked(io).mockReturnValueOnce(aLog() as never)
    reconnectSocket()
    expect(joins()).toHaveLength(1)
    expect(reloaded).not.toHaveBeenCalled()

    pauseShared()
    expect(log.disconnect).toHaveBeenCalledOnce()
    reconnectSocket()
    expect(log.connect).toHaveBeenCalledTimes(2)
    expect(joins()).toHaveLength(2)
    expect(reloaded).toHaveBeenCalledOnce()

    hook.unmount()
    pauseShared()
    reconnectSocket()
    expect(joins()).toHaveLength(2)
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
