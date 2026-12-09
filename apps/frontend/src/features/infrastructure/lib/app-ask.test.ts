import { describe, expect, it } from 'vitest'
import { askSaid, waitingSaid } from './app-ask'
import { shownTime } from './dependency-lines'

describe('what an app shows of a job asked for that has not started', () => {
  it('says the job waits for Temporal, since when and why, and that it starts when Temporal answers', () => {
    const since = '2026-12-09T10:00:00.000Z'
    expect(askSaid({ action: 'app-resize', generation: 3, at: since, waiting: { dependency: 'temporal', name: 'Temporal', since, reason: 'it refused the connection (ECONNREFUSED)' } }))
      .toBe(`The disk resize waits for Temporal, which isn't answering since ${shownTime(since)}: it refused the connection (ECONNREFUSED). It starts when Temporal answers.`)
  })

  it('says a job Temporal refused for good was refused, and why', () => {
    expect(askSaid({ action: 'app-resize', generation: 3, at: 't', refused: { why: 'the disk resize could not be started: namespace gone', at: 't' } }))
      .toBe('The disk resize was refused: the disk resize could not be started: namespace gone. Withdraw it, or ask again once Koala is fixed.')
  })

  it('says a job asked a moment ago is starting', () => {
    expect(askSaid({ action: 'app-deploy', generation: 1, at: '2026-12-09T10:00:00.000Z' })).toBe('The deploy is starting.')
  })

  it('says the same of a build that waits for Temporal', () => {
    const since = '2026-12-09T10:00:00.000Z'
    expect(waitingSaid('This build', { dependency: 'temporal', name: 'Temporal', since, reason: 'it is unavailable' })).toBe(`This build waits for Temporal, which isn't answering since ${shownTime(since)}: it is unavailable. It starts when Temporal answers.`)
  })
  it('names whatever the job waits on, not only Temporal', () => {
    const since = '2026-12-09T10:00:00.000Z'
    expect(waitingSaid('The disk resize', { dependency: 'cluster', name: 'the cluster', since, reason: 'it refused the connection (ECONNREFUSED)' }))
      .toBe(`The disk resize waits for the cluster, which isn't answering since ${shownTime(since)}: it refused the connection (ECONNREFUSED). It starts when the cluster answers.`)
  })
})
