import { act } from '@testing-library/react'
import { vi } from 'vitest'
import { io } from 'socket.io-client'

type Listener = (payload?: unknown) => void

export interface LogSocket {
  said: [string, unknown][]
  connect: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
  hears: (event: string, payload: string) => void
  reconnects: () => void
}

export function logSocket(): LogSocket {
  const listeners = new Map<string, Listener[]>()
  const manager = new Map<string, Listener[]>()
  const adds = (to: Map<string, Listener[]>) => (event: string, listener: Listener): void => { to.set(event, [...(to.get(event) ?? []), listener]) }
  const drops = (from: Map<string, Listener[]>) => (event: string, listener: Listener): void => { from.set(event, (from.get(event) ?? []).filter((one) => one !== listener)) }
  const tells = (to: Map<string, Listener[]>, event: string, payload?: unknown): void => { act(() => { for (const listener of to.get(event) ?? []) listener(payload) }) }
  const said: [string, unknown][] = []
  const connect = vi.fn()
  const disconnect = vi.fn()
  const socket = {
    connected: true, connect, disconnect,
    on: adds(listeners), off: drops(listeners),
    emit: (event: string, payload: unknown): void => { said.push([event, payload]) },
    io: { on: adds(manager), off: drops(manager) },
  }
  vi.mocked(io).mockReturnValue(socket as never)
  return { said, connect, disconnect, hears: (event, payload) => tells(listeners, event, payload), reconnects: () => tells(manager, 'reconnect') }
}
