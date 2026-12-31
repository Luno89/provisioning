import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPair } from 'jose';
import { CLI_ROOT as ROOT, CLI_ROOT_ISSUER as ISSUER, fakeCliRoot as aRoot, jsonOf, rootDown, signInWith as tokensWith } from '../testing/cli-root.js';
import { CliClient, CliRefused, RootUnreachable } from './cli-client.js';
import { failureOf } from './failures.js';
import { CLI_CLIENT_ID, koalaResourceOf } from './root-client.js';

const back =(session: { redirectUri: string; state: string }): URL => new URL(`${session.redirectUri}?code=c1&state=${session.state}&iss=${encodeURIComponent(ISSUER)}`);
const REDIRECT = 'http://127.0.0.1:4321/signed-in';

afterEach(() => { vi.useRealTimers(); });

describe('the CLI signing a person in through the browser', () => {
  it('keeps the tokens and who the person is once root\'s identity checks out', async () => {
    let nonce = '';
    const root = await aRoot(async (_form, idToken) => tokensWith(await idToken({ nonce })));
    const session = await new CliClient({ rootUrl: ROOT, reach: root.reach, now: () => 1_000 }).startLoopback(4321);
    const asking = new URL(session.authorizeUrl).searchParams;
    nonce = asking.get('nonce')!;
    expect([asking.get('client_id'), asking.get('redirect_uri'), asking.get('code_challenge_method')]).toEqual([CLI_CLIENT_ID, REDIRECT, 'S256']);
    expect(await session.finish(back(session))).toEqual({ accessToken: 'at', refreshToken: 'rt', expiresAtMs: 1_201_000, person: { id: 'ada', email: 'ada@example.com' } });
    expect(root.asked.at(-1)?.form.get('redirect_uri')).toBe(REDIRECT);
  });

  it.each([
    ['made for another sign-in', { nonce: 'another' }],
    ['made for another program', { aud: 'someone-else' }],
    ['made by another issuer', { iss: 'https://elsewhere.test' }],
    ['that has run out', { expired: true }],
  ] as const)('keeps nothing of an identity %s', async (_what, over) => {
    let nonce = '';
    const root = await aRoot(async (_form, idToken) => tokensWith(await idToken({ nonce, ...over })));
    const session = await new CliClient({ rootUrl: ROOT, reach: root.reach }).startLoopback(4321);
    nonce = new URL(session.authorizeUrl).searchParams.get('nonce')!;
    await expect(session.finish(back(session))).rejects.toThrow();
  });

  it('keeps nothing of an identity root did not sign', async () => {
    const forged = (await generateKeyPair('Ed25519')).privateKey;
    let nonce = '';
    const root = await aRoot(async (_form, idToken) => tokensWith(await idToken({ nonce, key: forged })));
    const session = await new CliClient({ rootUrl: ROOT, reach: root.reach }).startLoopback(4321);
    nonce = new URL(session.authorizeUrl).searchParams.get('nonce')!;
    await expect(session.finish(back(session))).rejects.toThrow(/signature/i);
  });

  it('says what root said when root sends the person back without a sign-in', async () => {
    const root = await aRoot(() => jsonOf(500, {}));
    const session = await new CliClient({ rootUrl: ROOT, reach: root.reach }).startLoopback(4321);
    await expect(session.finish(new URL(`${REDIRECT}?error=access_denied&error_description=${encodeURIComponent('not today')}&state=${session.state}&iss=${encodeURIComponent(ISSUER)}`)))
      .rejects.toThrow('not today');
  });
});

describe('the CLI waiting for a code to be confirmed on another screen', () => {
  const polledAt = async (answers: Array<string | 'down' | 'tokens'>) => {
    vi.useFakeTimers();
    const started = Date.now();
    const at: number[] = [];
    const said: string[] = [];
    const root = await aRoot(async (_form, idToken) => {
      at.push((Date.now() - started) / 1000);
      const next = answers.shift();
      if (next === undefined) throw new Error('polled more often than expected');
      if (next === 'down') return rootDown(ROOT);
      return next === 'tokens' ? tokensWith(await idToken()) : jsonOf(400, { error: next });
    });
    const cli = new CliClient({ rootUrl: ROOT, reach: root.reach });
    const device = await cli.startDevice();
    const ended = cli.pollDevice(device, (line) => said.push(line)).then((tokens) => tokens.person.id, (err: Error) => err);
    let done = false;
    void ended.then(() => { done = true; });
    while (!done) await vi.advanceTimersByTimeAsync(500);
    return { at, said, ended: await ended };
  };

  it('waits as long as root says the code is still waiting, past the lifetime the code was announced with', async () => {
    const { at, ended } = await polledAt([...Array<string>(20).fill('authorization_pending'), 'tokens']);
    expect(ended).toBe('ada');
    expect(at.at(-1)).toBeGreaterThan(100);
  });

  it('polls more slowly for good once root asks it to slow down', async () => {
    const { at } = await polledAt(['authorization_pending', 'slow_down', 'authorization_pending', 'authorization_pending', 'tokens']);
    const gaps = at.slice(1).map((when, index) => Math.round(when - at[index]!));
    expect(gaps).toEqual([5, 10, 10, 10]);
  });

  it('goes on waiting when root cannot be reached for a while, and says so', async () => {
    const { said, ended } = await polledAt(['authorization_pending', 'down', 'tokens']);
    expect(ended).toBe('ada');
    expect(said).toEqual([expect.stringContaining('root cannot be reached')]);
  });

  it.each([
    ['access_denied', /refused on root's page/],
    ['expired_token', /code ran out/],
    ['invalid_grant', /code ran out/],
  ])('ends on %s, saying what happened', async (error, words) => {
    const { ended } = await polledAt(['authorization_pending', error]);
    expect(ended).toBeInstanceOf(CliRefused);
    expect((ended as Error).message).toMatch(words);
  });
});

describe('what the CLI does with the sign-in it holds', () => {
  it('asks for a Koala\'s token with its own access token, which ends with the sign-in, and never with an identity', async () => {
    const root = await aRoot(() => jsonOf(200, { access_token: 'koala-token', token_type: 'Bearer', issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', expires_in: 300 }));
    expect(await new CliClient({ rootUrl: ROOT, reach: root.reach }).koalaToken('at', 'inst-1')).toBe('koala-token');
    expect(Object.fromEntries(root.asked.at(-1)!.form)).toMatchObject({
      client_id: CLI_CLIENT_ID, subject_token: 'at', subject_token_type: 'urn:ietf:params:oauth:token-type:access_token', resource: koalaResourceOf('inst-1'),
    });
  });

  it('tells a refusal, in root\'s words, from a root that cannot be reached', async () => {
    const refusing = await aRoot(() => jsonOf(400, { error: 'invalid_grant', error_description: 'refresh token not found' }));
    const refused = new CliClient({ rootUrl: ROOT, reach: refusing.reach }).koalaToken('at', 'inst-1');
    await expect(refused).rejects.toBeInstanceOf(CliRefused);
    await expect(refused).rejects.toMatchObject({ error: 'invalid_grant', message: expect.stringContaining('refresh token not found') as string });
    await expect(new CliClient({ rootUrl: ROOT, reach: refusing.reach }).refresh('rt')).rejects.toMatchObject({ error: 'invalid_grant', message: 'this sign-in has ended at root; run koala login again' });
    const down = new CliClient({ rootUrl: ROOT, reach: rootDown }).refresh('rt');
    await expect(down).rejects.toBeInstanceOf(RootUnreachable);
    await expect(down).rejects.toThrow(/https:\/\/root\.test cannot be reached/);
  });

  it('has a root that cannot be reached asked again, and a refusal taken as final', async () => {
    const met = (reach: typeof fetch) => new CliClient({ rootUrl: ROOT, reach }).koalaToken('at', 'inst-1').then(() => { throw new Error('root gave a token'); }, failureOf);
    expect(await met(rootDown)).toMatchObject({ kind: 'temporary', reason: expect.stringContaining('https://root.test cannot be reached') as string });
    expect(await met((await aRoot(() => jsonOf(400, { error: 'invalid_grant' }))).reach)).toMatchObject({ kind: 'final' });
  });

  it('hands the sign-in back to root', async () => {
    const root = await aRoot(() => jsonOf(500, {}));
    await new CliClient({ rootUrl: ROOT, reach: root.reach }).revoke('rt');
    expect(root.asked.at(-1)).toMatchObject({ path: '/oidc/token/revocation' });
    expect(root.asked.at(-1)!.form.get('token')).toBe('rt');
  });

  it('says when an address is no Koala root', async () => {
    await expect(new CliClient({ rootUrl: 'https://shop.test', reach: async () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }) }).startDevice())
      .rejects.toThrow(/https:\/\/shop\.test does not answer as a Koala root/);
  });
});
