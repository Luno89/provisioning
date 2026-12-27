import type { CliClient, CliTokens } from '@koala/engine-core/cli-client';
import { configFromTokens, loadCliConfig, saveCliConfig } from './cli-config.js';
import { loopback } from './loopback.js';
import { changingSignIn, clientOf, type CliIo } from './signed-in.js';

const never = new Promise<never>(() => undefined);

async function withCode(io: CliIo, client: CliClient): Promise<CliTokens> {
  const device = await client.startDevice();
  io.say(`On any device, open ${device.verification_uri_complete ?? device.verification_uri}`);
  io.say(`and check that it shows this code: ${device.user_code}`);
  io.say('Waiting for you to allow it there. Press Ctrl-C to stop.');
  return client.pollDevice(device, (line) => io.warn(line));
}

async function inBrowser(io: CliIo, client: CliClient): Promise<CliTokens | Error> {
  const here = await loopback();
  try {
    const session = await client.startLoopback(here.port);
    io.say(`Sign in in your browser. If it did not open, open this on this computer: ${session.authorizeUrl}`);
    const notOpened = io.openBrowser(session.authorizeUrl).then(() => never, (err: Error) => err);
    const back = await Promise.race([here.cameBack(session.state), notOpened]);
    if (back instanceof Error) return back;
    try {
      const tokens = await session.finish(back.url);
      back.answer(200, `You are signed in as ${tokens.person.email}. You can close this tab and go back to your terminal.`);
      return tokens;
    } catch (err) {
      back.answer(400, `You are not signed in: ${(err as Error).message}`);
      throw err;
    }
  } finally {
    await here.close();
  }
}

async function tokensFor(io: CliIo, client: CliClient, device: boolean): Promise<CliTokens> {
  if (device) return withCode(io, client);
  const signedIn = await inBrowser(io, client);
  if (!(signedIn instanceof Error)) return signedIn;
  io.warn(`No browser opened here (${signedIn.message}), so sign in with a code instead.`);
  return withCode(io, client);
}

const rootOf = (given: string): string => {
  const url = URL.canParse(given) ? new URL(given) : undefined;
  if (!url || !['http:', 'https:'].includes(url.protocol)) throw new Error(`${given} is not root's address: give it as koala login --root https://your-root`);
  return url.href.replace(/\/+$/, '');
};

export async function login(io: CliIo, asked: { root?: string | undefined; device: boolean }): Promise<string[]> {
  const before = await loadCliConfig(io.folder);
  const given = asked.root ?? io.rootUrl ?? before?.rootUrl;
  if (!given) throw new Error('the CLI does not know your root yet: run koala login --root https://your-root');
  const rootUrl = rootOf(given);
  const tokens = await tokensFor(io, clientOf(io, rootUrl), asked.device);
  const replaced = await changingSignIn(io, async () => {
    const held = await loadCliConfig(io.folder);
    await saveCliConfig(io.folder, configFromTokens(rootUrl, tokens, held?.rootUrl === rootUrl && held.person.id === tokens.person.id ? held.koalaId : undefined));
    return held;
  });
  const lines = [`Signed in to ${rootUrl} as ${tokens.person.email}.`];
  if (!replaced) return lines;
  try {
    await clientOf(io, replaced.rootUrl).revoke(replaced.refreshToken);
    return lines;
  } catch (err) {
    return [...lines, `The sign-in this replaces (${replaced.person.email} at ${replaced.rootUrl}) could not be ended: ${(err as Error).message}. Sign out everywhere in your browser there to end it.`];
  }
}
