export interface SigningOut {
  pause: () => void
  resume: () => void
  drop: () => void
  endSession: () => Promise<string | undefined>
}

export async function signOut(steps: SigningOut): Promise<string | undefined> {
  steps.pause()
  try {
    const endAt = await steps.endSession()
    steps.drop()
    return endAt
  } catch (err) {
    steps.resume()
    throw err
  }
}
