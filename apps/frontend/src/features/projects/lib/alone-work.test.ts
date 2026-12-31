import { describe, expect, it } from 'vitest'
import type { PlanProposal } from '@koala/harness-types'
import { aloneResult, aloneStanding } from './alone-work'
import type { Leaf } from './leaf-types'

const leaf = (over: Partial<Leaf> = {}): Leaf => ({ id: 'l1', branchId: 'b1', title: 'Which queue?', status: 'pending', updatedAt: '2026-12-29T10:00:00Z', ...over })
const plan = (status: PlanProposal['status'], reason?: string) => ({ id: 'p1', status, ...(reason ? { reason } : {}) })
const running = { state: 'running' as const, startedAt: 't' }
const nothing = { plans: [], leaves: [], run: { state: 'none' as const }, waiting: 0 }

describe('where work without a project stands', () => {
  it('is beginning while its plan is being built, says why when that failed, and says when nothing was asked yet', () => {
    expect(aloneStanding({ ...nothing, plans: [plan('adopting')] })).toEqual({ state: 'beginning', text: 'Koala is beginning', tone: 'warn' })
    expect(aloneStanding({ ...nothing, plans: [plan('failed', 'Gitea is down')] })).toEqual({ state: 'not-begun', text: 'Koala could not begin: Gitea is down', tone: 'bad', planId: 'p1' })
    expect(aloneStanding(nothing)).toEqual({ state: 'nothing', text: 'Nothing is planned yet', tone: 'off' })
  })

  it('is being worked while its run goes', () => {
    expect(aloneStanding({ ...nothing, plans: [plan('adopted')], leaves: [leaf({ status: 'running' })], run: running })).toEqual({ state: 'working', text: 'Koala is working on it', tone: 'warn' })
    expect(aloneStanding({ ...nothing, leaves: [leaf({ status: 'claimed' })], run: running })?.text).toBe('Koala is checking its result')
  })

  it('waits for the person when something was asked of them, or the judge left the claim to them', () => {
    expect(aloneStanding({ ...nothing, leaves: [leaf({ status: 'running' })], run: running, waiting: 1 })).toEqual({ state: 'waiting', text: 'Waiting for you', tone: 'warn' })
    const left = leaf({ status: 'claimed', claim: { evidence: 'wrote it', at: '1' }, review: { verdict: 'concern', at: '2' } })
    expect(aloneStanding({ ...nothing, leaves: [left], run: running })?.state).toBe('waiting')
    expect(aloneStanding({ ...nothing, plans: [plan('proposed')], waiting: 1 })?.state).toBe('waiting')
  })

  it('is done once every story that was not cancelled is verified', () => {
    expect(aloneStanding({ ...nothing, leaves: [leaf({ status: 'succeeded', verified: true }), leaf({ id: 'l2', status: 'cancelled' })], run: running })).toEqual({ state: 'done', text: 'Done', tone: 'good' })
  })

  it('says it failed with why, that it was stopped, or that nobody is working it and why', () => {
    const failed = leaf({ status: 'failed', attempts: [{ attempt: 1, error: 'first', failedAt: 't' }, { attempt: 2, error: 'no source answered\nstack', failedAt: 't' }] })
    expect(aloneStanding({ ...nothing, leaves: [failed] })).toEqual({ state: 'failed', text: 'It failed: no source answered', tone: 'bad' })
    expect(aloneStanding({ ...nothing, leaves: [leaf({ status: 'failed' })] })?.text).toBe('It failed')
    expect(aloneStanding({ ...nothing, leaves: [leaf({ status: 'cancelled' })] })).toEqual({ state: 'stopped', text: 'You cancelled it', tone: 'off' })
    expect(aloneStanding({ ...nothing, leaves: [leaf()], run: { state: 'finished', startedAt: 't', result: { outcome: 'stopped' } as never } })).toEqual({ state: 'stopped', text: 'You stopped it', tone: 'off' })
    expect(aloneStanding({ ...nothing, leaves: [leaf()], run: { state: 'failed', startedAt: 't', reason: 'the worker died' } })).toEqual({ state: 'idle', text: 'Not being worked: the worker died', tone: 'bad' })
    expect(aloneStanding({ ...nothing, leaves: [leaf()], run: { state: 'unavailable' } })).toEqual({ state: 'idle', text: 'Not being worked: Temporal is not reachable', tone: 'bad' })
    expect(aloneStanding({ ...nothing, leaves: [leaf()] })).toEqual({ state: 'idle', text: 'Not being worked', tone: 'off' })
  })

  it('does not say what it could not read', () => {
    expect(aloneStanding({ ...nothing, leaves: [leaf()], run: undefined })).toBeUndefined()
    expect(aloneStanding({ ...nothing, plans: undefined })).toBeUndefined()
    expect(aloneStanding({ ...nothing, plans: undefined, run: undefined, leaves: [leaf({ status: 'succeeded', verified: true })] })?.state).toBe('done')
  })
})

describe('what work without a project made', () => {
  const claim = (files: string[], at = '2026-12-29T10:00:00Z') => ({ evidence: 'done', commit: 'abc', files, at })

  it('is the document written, not the plan\'s own files, with every other file beside it and when it was made', () => {
    const made = leaf({ status: 'succeeded', verified: true, claim: claim(['PLAN.md', 'leaves/l1.md', 'data/raw.csv', 'paper.md']), findings: 'Use the second.' })
    expect(aloneResult([made], 't1')).toEqual({
      main: { workspace: 'tree-t1', path: 'paper.md', at: 'abc', story: 'l1' },
      others: [{ workspace: 'tree-t1', path: 'data/raw.csv', at: 'abc', story: 'l1' }],
      findings: 'Use the second.',
      at: '2026-12-29T10:00:00Z',
    })
  })

  it('is the latest finished story\'s, and what it found when it wrote no document', () => {
    const early = leaf({ status: 'succeeded', verified: true, claim: claim(['one.md'], '2026-12-28T10:00:00Z') })
    const late = leaf({ id: 'l2', status: 'succeeded', verified: true, claim: claim(['two.md']) })
    expect(aloneResult([late, early], 't1')).toMatchObject({ main: { path: 'two.md' }, others: [{ path: 'one.md' }] })
    expect(aloneResult([leaf({ status: 'succeeded', verified: true, claim: { evidence: 'said', at: 'x' }, findings: 'Neither.' })], 't1')).toEqual({ others: [], findings: 'Neither.', at: 'x' })
  })

  it('is nothing until a story is verified', () => {
    expect(aloneResult([leaf({ status: 'claimed', claim: claim(['paper.md']) })], 't1')).toBeUndefined()
  })
})
