import { CliClient } from '@koala/engine-core/cli-client';
import { ignore } from '@koala/engine-core/failures';
import { configFromTokens, loadCliConfig, saveCliConfig, type CliConfig } from './cli-config.js';

// The CLI talks to a Koala. It keeps the sign-in with root fresh (taking a new root
// token when the one it holds runs out), trades the person's id token for a fresh
// five-minute token to the named Koala, and asks that Koala who it is there. Reaching
// a Koala from the terminal is the whole of it: root admitted the person, and the Koala
// takes the token the way it takes any of the person's own.

export interface KoalaStatus {
  koalaId: string;
  address: string;
  person: string;
  claims: string[];
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

// The id token's own expiry, in seconds since the epoch. It is the token the CLI trades
// for a Koala token, so it has to be fresh even when the access token still holds.
const idTokenExpiry = (idToken: string): number | undefined => {
  const payload = idToken.split('.')[1];
  if (!payload) return undefined;
  let claims: Record<string, unknown> = {};
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch (err) {
    ignore('an id token that will not decode is treated as stale, so the sign-in is refreshed')(err);
  }
  return typeof claims.exp === 'number' ? claims.exp : undefined;
};

// Keep the root sign-in fresh: if the access token or the id token is close to running
// out, take a new one with the refresh token, keeping the Koala the CLI is pointed at.
async function fresh(config: CliConfig): Promise<CliConfig> {
  const idExpiry = (idTokenExpiry(config.idToken) ?? 0) * 1000;
  if (config.expiresAtMs - 60_000 > Date.now() && idExpiry - 60_000 > Date.now()) return config;
  const tokens = await new CliClient({ rootUrl: config.rootUrl }).refresh(config.refreshToken);
  const renewed = configFromTokens(config.rootUrl, tokens, { koalaId: config.koalaId, koala: config.koala });
  await saveCliConfig(renewed);
  return renewed;
}

export async function status(opts: { koalaId: string; address: string }, env: NodeJS.ProcessEnv = process.env): Promise<KoalaStatus> {
  const config = await fresh(await loadCliConfig(env) ?? (() => { throw new Error('you are not signed in; run koala login'); })());
  const client = new CliClient({ rootUrl: config.rootUrl });
  const { accessToken } = await client.koalaToken(config.idToken, opts.koalaId);
  const address = opts.address.replace(/\/+$/, '');
  const answer = await fetch(`${address}/api/auth/me`, { headers: { authorization: `Bearer ${accessToken}` } });
  let body: Record<string, unknown> = {};
  try {
    body = (await answer.json()) as Record<string, unknown>;
  } catch (err) {
    ignore('a refusal may come with no body this can parse; the status still names it')(err);
  }
  if (!answer.ok) throw new Error(`the Koala at ${address} refused the CLI (${answer.status}): ${text(body.error) ?? 'no reason given'}`);
  const person = text(body.email) ?? text(body.id) ?? 'a person';
  const claims = Array.isArray(body.claims) ? (body.claims as Array<Record<string, unknown>>).map((claim) => text(claim.role) ?? JSON.stringify(claim)) : [];
  return { koalaId: opts.koalaId, address, person, claims };
}
