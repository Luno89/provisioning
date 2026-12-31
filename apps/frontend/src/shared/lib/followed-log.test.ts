import { describe, expect, it } from 'vitest'
import { followedLog } from './followed-log'

describe('a log read once and then followed, whose follower first sends its last lines again', () => {
  it('shows a short log once, though all of it is sent again', () => {
    expect(followedLog('one\ntwo\n', 'one\ntwo\nthree\n')).toBe('one\ntwo\nthree\n')
  })

  it('keeps the start of a long log, whose last lines alone are sent again', () => {
    expect(followedLog('one\ntwo\nthree\n', 'two\nthree\nfour\n')).toBe('one\ntwo\nthree\nfour\n')
  })

  it('loses nothing of what was read while only part of it has been sent again', () => {
    expect(followedLog('one\ntwo\nthree\n', 'two\n')).toBe('one\ntwo\nthree\n')
  })

  it('tells lines that repeat apart by what follows them', () => {
    expect(followedLog('wait\nwait\ndone\n', 'wait\ndone\nnext\n')).toBe('wait\nwait\ndone\nnext\n')
  })

  it('joins only at the start of a line', () => {
    expect(followedLog('a step\n', 'step\n')).toBe('a step\nstep\n')
  })

  it('puts what it hears after what it read when none of it was read before', () => {
    expect(followedLog('Waiting for logs...', 'one\n')).toBe('Waiting for logs...one\n')
  })

  it('is what was read until anything is heard, and what was heard when nothing was read', () => {
    expect(followedLog('one\n', '')).toBe('one\n')
    expect(followedLog('', 'one\n')).toBe('one\n')
  })
})
