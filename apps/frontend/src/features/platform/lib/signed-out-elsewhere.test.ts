import { describe, expect, it } from 'vitest'
import { askedWhoIsSignedIn } from './signed-out-elsewhere'

describe('a page whose connection was refused for good', () => {
  it('shows itself signed out when the server says no one is signed in here any more', async () => {
    const shown: string[] = []
    await askedWhoIsSignedIn(async () => null, () => shown.push('signed out'))
    expect(shown).toEqual(['signed out'])
  })

  it('stays as it is when the person is still signed in or the server cannot be reached right now', async () => {
    const shown: string[] = []
    await askedWhoIsSignedIn(async () => ({ id: 'ann' }), () => shown.push('signed out'))
    await askedWhoIsSignedIn(async () => { throw new Error('502 Bad Gateway') }, () => shown.push('signed out'))
    expect(shown).toEqual([])
  })
})
