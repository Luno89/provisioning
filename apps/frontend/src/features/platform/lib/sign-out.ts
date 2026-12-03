export interface SigningOut<T> {
  pause: () => void
  resume: () => void
  drop: () => void
  endSession: () => Promise<T>
}

export async function signOut<T>(steps: SigningOut<T>): Promise<T> {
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
