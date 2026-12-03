import { describe, expect, it } from 'vitest'
import { askedWhoIsSignedIn } from './signed-out-elsewhere'

describe('a page whose connection was refused for good', () => {
  it('shows itself signed out when the server says no one is signed in here any more', async () => {
    const shown: string[] = []
    await askedWhoIsSignedIn(async () => null, () => shown.push('signed out'))
    expect(shown).toEqual(['signed out'])
  })

  it('stays as it is when the person is still signed in', async () => {
    const shown: string[] = []
    await askedWhoIsSignedIn(async () => ({ id: 'ann' }), () => shown.push('signed out'))
    expect(shown).toEqual([])
  })
})
