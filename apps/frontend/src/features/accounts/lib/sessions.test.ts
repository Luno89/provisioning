import { describe, expect, it } from 'vitest'
import { sessionLine } from './sessions'

const NOW = Date.parse('2026-12-03T12:00:00.000Z')

describe('a session as one line', () => {
  it('names the browser, the address and how long ago it signed in', () => {
    expect(sessionLine({ current: false, address: '203.0.113.4', device: 'Firefox on Linux', signedInAt: NOW - 2 * 60 * 60 * 1000 }, NOW)).toBe('Firefox on Linux · 203.0.113.4 · signed in 2h ago')
  })

  it('says plainly when no address was recorded, and leaves out what it does not know', () => {
    expect(sessionLine({ current: false, address: null, device: 'Edge on Windows', signedInAt: NOW - 5 * 60 * 1000 }, NOW)).toBe('Edge on Windows · address not recorded · signed in 5m ago')
    expect(sessionLine({ current: false, address: null, device: null, signedInAt: null }, NOW)).toBe('A browser · address not recorded')
  })
})
