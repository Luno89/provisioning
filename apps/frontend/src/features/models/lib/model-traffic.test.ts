import { describe, expect, it } from 'vitest'
import type { ModelTraffic } from '../api'
import { otherTraffic, trafficOf, trafficSaid } from './model-traffic'

const now = Date.parse('2026-10-05T12:00:00.000Z')
const bucket = (over: Partial<ModelTraffic> = {}): ModelTraffic => ({ key: 'm1', label: 'Tabbyapi-Production', inFlight: 0, queued: 0, totalRequests: 0, total429: 0, totalErrors: 0, ...over })

describe('what a model\'s traffic says', () => {
  it('says a model is answering, how many wait, and its totals since Koala\'s server started', () => {
    expect(trafficSaid(bucket({ inFlight: 1, queued: 2, totalRequests: 40, totalErrors: 1, lastStatus: 200 }), now))
      .toBe('answering · 2 waiting · 40 requests · 0 busy (429) · 1 error · last answer 200')
  })

  it('says a model is idle when nothing is asked of it, and leaves the last answer out when there was none', () => {
    expect(trafficSaid(bucket({ totalRequests: 1 }), now)).toBe('idle · 0 waiting · 1 request · 0 busy (429) · 0 errors')
  })

  it('says a model is paused, and for how long, while its server said it was busy', () => {
    expect(trafficSaid(bucket({ cooldownUntil: '2026-10-05T12:00:12.000Z', totalRequests: 3, total429: 1, lastStatus: 429 }), now))
      .toBe('paused 12s · 0 waiting · 3 requests · 1 busy (429) · 0 errors · last answer 429')
  })

  it('no longer says paused once the pause is over', () => {
    expect(trafficSaid(bucket({ cooldownUntil: '2026-10-05T11:59:00.000Z', inFlight: 1 }), now)).toMatch(/^answering · /)
  })
})

describe('whose traffic is whose', () => {
  const traffic = [bucket({ key: 'm1' }), bucket({ key: 'or', label: 'OpenRouter · glm' })]

  it('finds a model\'s traffic by the model\'s id', () => {
    expect(trafficOf(traffic, 'm1')?.label).toBe('Tabbyapi-Production')
    expect(trafficOf(traffic, 'm2')).toBeUndefined()
  })

  it('leaves for the others every model that is not among those named', () => {
    expect(otherTraffic(traffic, ['m1']).map((one) => one.label)).toEqual(['OpenRouter · glm'])
    expect(otherTraffic(traffic, [])).toHaveLength(2)
  })
})
