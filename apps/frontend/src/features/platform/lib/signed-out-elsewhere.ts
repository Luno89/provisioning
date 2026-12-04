export async function askedWhoIsSignedIn(whoIsSignedIn: () => Promise<unknown>, signedOut: () => void): Promise<void> {
  if (await whoIsSignedIn() === null) signedOut()
}
