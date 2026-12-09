import { describe, expect, it } from 'vitest'
import { askSaid, waitingSaid } from './app-ask'
import { shownTime } from './dependency-lines'

describe('what an app shows of a job asked for that has not started', () => {
  it('says the job waits for Temporal, since when and why, and that it starts when Temporal answers', () => {
    const since = '2026-12-09T10:00:00.000Z'
    expect(askSaid({ action: 'app-resize', generation: 3, at: since, waiting: { dependency: 'temporal', since, reason: 'it refused the connection (ECONNREFUSED)' } }))
      .toBe(`The disk resize waits for Temporal, which isn't answering since ${shownTime(since)}: it refused the connection (ECONNREFUSED). It starts when Temporal answers.`)
  })

  it('says a job asked a moment ago is starting', () => {
    expect(askSaid({ action: 'app-deploy', generation: 1, at: '2026-12-09T10:00:00.000Z' })).toBe('The deploy is starting.')
  })

  it('says the same of a build that waits for Temporal', () => {
    const since = '2026-12-09T10:00:00.000Z'
    expect(waitingSaid('This build', { dependency: 'temporal', since, reason: 'it is unavailable' })).toBe(`This build waits for Temporal, which isn't answering since ${shownTime(since)}: it is unavailable. It starts when Temporal answers.`)
  })
})
