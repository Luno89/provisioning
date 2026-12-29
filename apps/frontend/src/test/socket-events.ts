export const socketHandlers = new Map<string, (payload?: unknown) => unknown>()

export const useSocketEvent = <T,>(event: string, handler: (payload: T) => unknown): void => { socketHandlers.set(event, handler as (payload?: unknown) => unknown) }

export const saidNow: [string, unknown][] = []

export const sayNow = (event: string, payload: unknown): void => { saidNow.push([event, payload]) }

export interface ConnectionFollower { connected: () => void; dropped?: () => void }

export const connectionFollowers = new Set<ConnectionFollower>()

export const followConnection = (follower: ConnectionFollower): (() => void) => {
  connectionFollowers.add(follower)
  return () => { connectionFollowers.delete(follower) }
}

export const reconnectedListeners= new Set<() => void>()

export const onReconnected = (listener: () => void): (() => void) => {
  reconnectedListeners.add(listener)
  return () => { reconnectedListeners.delete(listener) }
}
