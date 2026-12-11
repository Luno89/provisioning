import { describe, expect, it } from 'vitest'
import { buildActionsOf } from './build-actions'

const run = (over: Record<string, unknown>) => ({ id: 'r1', projectId: 'p', commitSha: 'abc', ref: 'main', status: 'failed', startedAt: 't', attempt: 1, can: ['build'], ...over }) as never

describe('what a build row offers', () => {
  it('offers Build again only on the latest attempt of its commit, once it failed, to whoever may build', () => {
    const first = run({})
    const second = run({ id: 'r2', attempt: 2, status: 'running' })
    expect(buildActionsOf(first, [first, second])).toEqual({ buildAgain: false, askAgain: false, withdraw: false })
    expect(buildActionsOf(first, [first])).toEqual({ buildAgain: true, askAgain: false, withdraw: false })
    expect(buildActionsOf(run({ can: [] }), [run({ can: [] })])).toEqual({ buildAgain: false, askAgain: false, withdraw: false })
  })

  it('offers asking again and withdrawing for a refused build to whoever may build', () => {
    const refused = run({ status: 'queued', refused: { why: 'w', at: 't' } })
    expect(buildActionsOf(refused, [refused])).toEqual({ buildAgain: false, askAgain: true, withdraw: true })
    const seenOnly = run({ status: 'queued', refused: { why: 'w', at: 't' }, can: [] })
    expect(buildActionsOf(seenOnly, [seenOnly])).toEqual({ buildAgain: false, askAgain: false, withdraw: false })
  })
})
