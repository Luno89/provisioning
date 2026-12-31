import { describe, expect, it } from 'vitest'
import { catchUpAsk } from './catch-up'

const missed = (messages: number) => ({ at: 't', messageId: 'm1', messages })

describe('what Koala is asked, to catch someone up', () => {
  it('says how many messages they missed and the first one\'s words, on one line and cut short', () => {
    expect(catchUpAsk(missed(3), 'the price\n  changed')).toBe('Catch me up on the last 3 messages here, from “the price changed” on.')
    expect(catchUpAsk(missed(1), 'x'.repeat(200))).toBe(`Catch me up on the last message here, from “${'x'.repeat(80)}” on.`)
  })

  it('quotes nothing when the first message has no words', () => {
    expect(catchUpAsk(missed(2), '  ')).toBe('Catch me up on the last 2 messages here.')
  })
})
