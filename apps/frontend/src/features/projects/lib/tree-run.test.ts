import { describe, expect, it } from 'vitest'
import { asksOf } from './tree-run'

const ask = { runId: 'r1', callId: 'c1', tool: 'delete_file', message: 'May I?' }

describe('what a tree\'s run is asking', () => {
  it('is what it asks while it runs', () => {
    expect(asksOf({ state: 'running', startedAt: 't', asking: [ask] })).toEqual([ask])
    expect(asksOf({ state: 'running', startedAt: 't' })).toEqual([])
  })

  it('is nothing once it does not run, nor before it is read', () => {
    expect(asksOf({ state: 'finished', startedAt: 't', result: { outcome: 'stopped', awaitingReview: [] } })).toEqual([])
    expect(asksOf({ state: 'none' })).toEqual([])
    expect(asksOf(undefined)).toEqual([])
  })
})
