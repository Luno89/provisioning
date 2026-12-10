import { ignore } from '@koala/engine-core/failures'

export async function askedWhoIsSignedIn(whoIsSignedIn: () => Promise<unknown>, signedOut: () => void): Promise<void> {
  const who = await whoIsSignedIn().catch(ignore('the server could not be reached to confirm sign-out, so the page stays as it is'))
  if (who === null) signedOut()
}
