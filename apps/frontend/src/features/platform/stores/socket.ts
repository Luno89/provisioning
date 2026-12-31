import { useEffect, useRef } from 'react'
import { io, type Socket } from 'socket.io-client'
import { SOCKET_URL } from '../../../api/client'
import { reconnectsAfterRefusal, tryAgainAfter, tryAgainAfterRefusal } from '../lib/socket-reconnect'

let shared: Socket | null = null
const reconnectedListeners = new Set<() => void>()

const opened = (): Socket => {
  const socket = io(SOCKET_URL, { withCredentials: true, autoConnect: false })
  socket.on('disconnect', (reason: string) => { if (tryAgainAfter(reason)) socket.connect() })
  reconnectsAfterRefusal(socket)
  return socket
}

const refusedListeners = new Set<() => void>()

export function onRefused(listener: () => void): () => void {
  refusedListeners.add(listener)
  return () => { refusedListeners.delete(listener) }
}

const openedShared = (): Socket => {
  const socket = opened()
  socket.on('connect_error', (err: unknown) => { if (!tryAgainAfterRefusal(err)) for (const listener of refusedListeners) listener() })
  let connectedBefore = false
  socket.on('connect', () => {
    if (connectedBefore) for (const listener of reconnectedListeners) listener()
    connectedBefore = true
  })
  return socket
}

export function onReconnected(listener: () => void): () => void {
  reconnectedListeners.add(listener)
  return () => { reconnectedListeners.delete(listener) }
}

export function getSocket(): Socket {
  if (!shared) shared = openedShared()
  return shared
}

export function reconnectSocket(): void {
  const socket = getSocket()
  if (!socket.connected) socket.connect()
  for (const log of followedLogs) log.takeUp()
}

export function sayNow(event: string, payload: unknown): void {
  const socket = getSocket()
  if (socket.connected) socket.emit(event, payload)
}

export interface ConnectionFollower {
  connected: () => void
  dropped?: (() => void) | undefined
}

export function followConnection({ connected, dropped }: ConnectionFollower): () => void {
  const socket = getSocket()
  socket.on('connect', connected)
  if (dropped) socket.on('disconnect', dropped)
  return () => {
    socket.off('connect', connected)
    if (dropped) socket.off('disconnect', dropped)
  }
}

interface FollowedLog {
  letGo: () => void
  takeUp: () => void
}

const followedLogs = new Set<FollowedLog>()

export function pauseShared(): void {
  shared?.disconnect()
  for (const log of followedLogs) log.letGo()
}

export function disconnectShared(): void {
  shared?.disconnect()
  shared = null
}

export function useSocketEvent<T = unknown>(
  event: string,
  handler: (payload: T) => unknown,
): void {
  const handlerRef = useRef(handler)
  useEffect(() => { handlerRef.current = handler })

  useEffect(() => {
    const socket = getSocket()
    const listener = (payload: T) => handlerRef.current(payload)
    socket.on(event, listener)
    return () => { socket.off(event, listener) }
  }, [event])
}

export function useLogSocket(opts: {
  room: string | null
  event?: 'log' | 'kube-log'
  onChunk: (chunk: string) => void
  onReconnect?: (() => void) | undefined
  join?: { emit: 'tail-pod'; payload: unknown } | undefined
}): void {
  const { room, event = 'log', join } = opts
  const onChunkRef = useRef(opts.onChunk)
  const onReconnectRef = useRef(opts.onReconnect)
  useEffect(() => {
    onChunkRef.current = opts.onChunk
    onReconnectRef.current = opts.onReconnect
  })

  const joinKey = join ? `${join.emit}:${JSON.stringify(join.payload)}` : ''

  useEffect(() => {
    if (!room) return undefined
    const socket = opened()
    const isKube = Boolean(join)

    const enter = () => {
      socket.emit(isKube ? 'join-kube-room' : 'join-room', room)
      if (join) socket.emit(join.emit, join.payload)
    }

    const reconnected = () => { onReconnectRef.current?.(); enter() }
    socket.on(event, (chunk: string) => onChunkRef.current(chunk))
    socket.io.on('reconnect', reconnected)
    socket.connect()
    enter()

    let gone = false
    const followed: FollowedLog = {
      letGo: () => {
        gone = true
        socket.disconnect()
      },
      takeUp: () => {
        if (!gone) return
        gone = false
        socket.connect()
        reconnected()
      },
    }
    followedLogs.add(followed)

    return () => {
      followedLogs.delete(followed)
      socket.emit(isKube ? 'leave-kube-room' : 'leave-room', room)
      socket.io.off('reconnect', reconnected)
      socket.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, event, joinKey])
}
