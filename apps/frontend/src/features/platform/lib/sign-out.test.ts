import { describe, expect, it } from 'vitest'
import { signOut } from './sign-out'

function socketAndSession(ending: () => Promise<string | undefined>) {
  const done: string[] = []
  const signingOut = signOut({
    pause: () => { done.push('socket paused') },
    resume: () => { done.push('socket resumed') },
    drop: () => { done.push('socket dropped') },
    endSession: async () => { done.push('session ended'); return ending() },
  })
  return { done, signingOut }
}

describe('signing out of an instance', () => {
  it('pauses its live connection before the session ends, so nothing asks again with a session the server just ended, then lets it go', async () => {
    const { done, signingOut } = socketAndSession(async () => 'https://root.test/session/end')
    expect(await signingOut).toBe('https://root.test/session/end')
    expect(done).toEqual(['socket paused', 'session ended', 'socket dropped'])
  })

  it('takes the live connection up again when the session could not be ended, since the person is still signed in', async () => {
    const { done, signingOut } = socketAndSession(async () => { throw new Error('Network Error') })
    await expect(signingOut).rejects.toThrow('Network Error')
    expect(done).toEqual(['socket paused', 'session ended', 'socket resumed'])
  })
})
