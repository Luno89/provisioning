import { RootUnreachable } from '@koala/engine-core/cli-client';
import { clearCliConfig, cliConfigFile, loadCliConfig } from './cli-config.js';
import { changingSignIn, clientOf, type CliIo } from './signed-in.js';

export async function logout(io: CliIo): Promise<string[]> {
  if (!(await loadCliConfig(io.folder))) return ['You were not signed in.'];
  return changingSignIn(io, async () => {
    const held = await loadCliConfig(io.folder);
    if (!held) return ['You were not signed in.'];
    try {
      await clientOf(io, held.rootUrl).revoke(held.refreshToken);
    } catch (err) {
      if (!(err instanceof RootUnreachable)) throw err;
      throw new Error(`${err.message}, so it could not end your sign-in and you are still signed in. Run koala logout again when root answers, or sign out everywhere in a browser at root. Deleting ${cliConfigFile(io.folder)} forgets it on this computer alone.`);
    }
    await clearCliConfig(io.folder);
    return [`Signed out ${held.person.email}: ${held.rootUrl} has ended this sign-in.`];
  });
}
