import type { ModelTraffic } from '../api'

const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`

const pausedFor = (bucket: ModelTraffic, now: number): number | undefined => {
  const until = bucket.cooldownUntil ? Date.parse(bucket.cooldownUntil) : NaN
  return Number.isFinite(until) && until > now ? Math.ceil((until - now) / 1000) : undefined
}

const doing = (bucket: ModelTraffic, now: number): string => {
  const pause = pausedFor(bucket, now)
  if (pause !== undefined) return `paused ${pause}s`
  return bucket.inFlight > 0 ? 'answering' : 'idle'
}

export const trafficSaid = (bucket: ModelTraffic, now: number): string => [
  doing(bucket, now),
  `${bucket.queued} waiting`,
  counted(bucket.totalRequests, 'request'),
  `${bucket.total429} busy (429)`,
  counted(bucket.totalErrors, 'error'),
  ...(bucket.lastStatus === undefined ? [] : [`last answer ${bucket.lastStatus}`]),
].join(' · ')

export const trafficOf = (traffic: readonly ModelTraffic[], modelId: string): ModelTraffic | undefined => traffic.find((bucket) => bucket.key === modelId)

export const otherTraffic = (traffic: readonly ModelTraffic[], modelIds: readonly string[]): ModelTraffic[] => traffic.filter((bucket) => !modelIds.includes(bucket.key))
