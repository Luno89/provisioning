import { describe, expect, it } from 'vitest'
import { askedAgain } from './asked-again'
import { answered, unanswered } from '../../../test/axios-answers'

describe('when the page asks again after a request failed', () => {
  it('never, for a refusal: it is final and shown at once', () => {
    for (const status of [400, 401, 403, 404, 409, 410, 422]) expect(askedAgain(answered(status, { error: 'Project not found' })), String(status)).toEqual({ when: 'never' })
  })

  it('never, for a fault on the backend\'s side, which is shown at once with its error id', () => {
    expect(askedAgain(answered(500, { error: 'Something went wrong on our side', errorId: 'e-1' }))).toEqual({ when: 'never' })
  })

  it('never, for Koala\'s own 429, which is a sign-in lock and shown at once', () => {
    expect(askedAgain(answered(429, { error: 'Too many tries; wait before trying again' }))).toEqual({ when: 'never' })
  })

  it('once the dependency a 503 names answers again', () => {
    expect(askedAgain(answered(503, { error: 'Gitea isn\'t answering since 10:00: it refused the connection', dependency: 'gitea', since: '2026-12-19T10:00:00.000Z', reason: 'it refused the connection' }))).toEqual({ when: 'dependency-answers', dependency: 'gitea' })
  })

  it('never, for a 503 that names no dependency to wait on', () => {
    expect(askedAgain(answered(503, { error: 'this backend is stopping' }))).toEqual({ when: 'never' })
  })

  it('once the page\'s connection to the backend returns, when the request got no answer at all', () => {
    expect(askedAgain(unanswered())).toEqual({ when: 'connection-returns' })
  })

  it('never, for a failure that was no request at all', () => {
    expect(askedAgain(new Error('the answer could not be read'))).toEqual({ when: 'never' })
  })
})
