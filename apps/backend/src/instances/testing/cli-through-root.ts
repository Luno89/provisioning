import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decodeJwt } from 'jose';
import { CliClient, type CliTokens, type DeviceRequest } from '@koala/engine-core/cli-client';
import { CLI_CLIENT_ID, TOKEN_EXCHANGE } from '@koala/engine-core/root-client';
import type { AccessRevoked } from '../../platform/lib/revocations.js';
import { SIGN_IN_PASSWORD, signedInWithPassword } from '../../accounts/testing/password-sign-in.js';
import { People } from '../../accounts/services/People.js';
import { SecurityEvents } from '../../accounts/services/SecurityEvents.js';
import { accountRouter } from '../../accounts/routes/account.js';
import { peopleRouter } from '../../accounts/routes/people.js';
import { instancesRouter } from '../routes/instances.js';
import { IdentityService } from '../services/IdentityService.js';
import { claimsFor, INTERACTION_PATH, runResourceOf } from '../lib/oidc.js';
import { cookieOf, remember, rootSigning, type Jar, type Served } from './through-root.js';
import { joinedProject, sharedApp, type SignInWorld } from './root-sign-in-behaviour.js';

export interface Page {
  url: URL;
  status: number;
  html: string;
  policy: string;
}

const formOf = (page: Page): { action: string; fields: Record<string, string> } => {
  const action = /<form[^>]*\saction="([^"]+)"/.exec(page.html)?.[1];
  if (!action) throw new Error(`the page at ${page.url.pathname} (${page.status}) holds no form: ${page.html.slice(0, 600)}`);
  const fields = [...page.html.matchAll(/<input[^>]*type="hidden"[^>]*>/g)].map(([input]) => [/name="([^"]*)"/.exec(input)?.[1] ?? '', /value="([^"]*)"/.exec(input)?.[1] ?? ''] as const);
  return { action, fields: Object.fromEntries(fields) };
};

export async function visit(jar: Jar, at: URL | string, form?: Record<string, string>): Promise<Page> {
  const url = new URL(at);
  const answer = await fetch(url, {
    method: form ? 'POST' : 'GET',
    redirect: 'manual',
    headers: { cookie: cookieOf(jar), accept: 'text/html', ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    ...(form ? { body: new URLSearchParams(form).toString() } : {}),
  });
  remember(jar, answer);
  const location = answer.headers.get('location');
  if (!location) return { url, status: answer.status, html: await answer.text(), policy: answer.headers.get('content-security-policy') ?? '' };
  const next = new URL(location, url);
  if (next.origin !== url.origin || next.searchParams.has('resume')) return { url: next, status: answer.status, html: '', policy: '' };
  return visit(jar, next);
}

const submit = (jar: Jar, page: Page, more: Record<string, string> = {}): Promise<Page> => {
  const { action, fields } = formOf(page);
  return visit(jar, new URL(action, page.url), { ...fields, ...more });
};

const worksUnderItsPolicy = (page: Page): void => {
  const allowed = (name: string): string[] => page.policy.split(';').map((directive) => directive.trim().split(/\s+/)).find(([held]) => held === name) ?? [];
  expect(allowed('script-src')).toContain("'self'");
  for (const [, script] of page.html.matchAll(/<script>([\s\S]*?)<\/script>/g)) expect(allowed('script-src')).toContain(`'sha256-${createHash('sha256').update(script!).digest('base64')}'`);
  expect(page.html).not.toMatch(/\son[a-z]+=/);
  expect(page.html).not.toMatch(/@import|(?:src|href)="https?:/);
};

const openedFrom = async (jar: Jar, device: DeviceRequest): Promise<Page> => {
  const sent = await visit(jar, device.verification_uri_complete!);
  worksUnderItsPolicy(sent);
  const asking = await submit(jar, sent);
  worksUnderItsPolicy(asking);
  return asking;
};

const polled = (cli: CliClient, device: DeviceRequest): Promise<CliTokens> =>
  cli.pollDevice({ ...device, interval: 0.02 }, (line) => { throw new Error(line); });

export const allowedAtRoot = async (jar: Jar, authorizeUrl: string): Promise<Page> => submit(jar, await visit(jar, authorizeUrl), { answer: 'allow' });

export const cliSignedInFrom = async <S extends Served>(world: SignInWorld<S>, jar: Jar): Promise<CliTokens> => {
  const session = await new CliClient({ rootUrl: world.root.url }).startLoopback(4517);
  return session.finish((await allowedAtRoot(jar, session.authorizeUrl)).url);
};

export const allowedOnTheDevicePage = async (jar: Jar, page: string): Promise<Page> => submit(jar, await submit(jar, await visit(jar, page)));

export const browserOf = async <S extends Served>(world: SignInWorld<S>, person: string): Promise<Jar> =>
  (await signedInWithPassword(world.root.url, world.rootDb.accounts, person)).jar;

const CLI_ASKED_FROM = '198.51.100.7';

export const cliSignedInWithACode = async <S extends Served>(world: SignInWorld<S>, jar: Jar): Promise<CliTokens> => {
  const cli = new CliClient({
    rootUrl: world.root.url,
    reach: (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set('x-forwarded-for', CLI_ASKED_FROM);
      return fetch(url, { ...init, headers });
    },
  });
  const device = await cli.startDevice();
  await allowedOnTheDevicePage(jar, device.verification_uri_complete!);
  return polled(cli, device);
};

interface Listed { id: string; said: string; cli?: 'signed-in' | 'ended' }

function rootShowsTheAccount<S extends Served>(world: SignInWorld<S>): { listed(jar: Jar): Promise<Listed[]>; end(jar: Jar, id: string): Promise<Response> } {
  rootServesTheCli(world);
  world.root.app.use('/api/account', accountRouter({
    removal: { preview: async () => undefined, remove: async () => { throw new Error('nobody removes an account here'); }, removalProgress: async () => undefined },
    clearSession: () => undefined,
    confirmed: async () => undefined,
    progressKey: 'no-removal-is-followed-here',
    security: new SecurityEvents({ db: world.rootDb }),
    cliSignIns: world.provider,
  }));
  return {
    listed: async (jar) => (await (await fetch(`${world.root.url}/api/account/security`, { headers: { cookie: cookieOf(jar) } })).json() as { events: Listed[] }).events.filter((event) => event.said.includes('CLI')),
    end: (jar, id) => fetch(`${world.root.url}/api/account/security/${id}/end-sign-in`, { method: 'POST', headers: { cookie: cookieOf(jar) } }),
  };
}

const EACH_WAY = [
  ['through a browser', cliSignedInFrom, /^The Koala CLI was signed in to your Koala account/],
  ['with a code', cliSignedInWithACode, /^The Koala CLI was signed in to your Koala account with a code, asked for from 198\.51\.100\.7\./],
] as const;

function cliInTheSecurityList<S extends Served>(world: SignInWorld<S>): void {
  const cli = (): CliClient => new CliClient({ rootUrl: world.root.url });
  const atTheKoala = (token: string): Promise<Response> => fetch(`${world.instance.url}/api/whoami`, { headers: { authorization: `Bearer ${token}` } });

  it.each(EACH_WAY)('lists a sign-in made %s once, as the CLI\'s and still signed in, to its own person alone', async (_way, signedIn, said) => {
    const account = rootShowsTheAccount(world);
    const [mine, theirs] = [await browserOf(world, 'u1'), await browserOf(world, 'u2')];
    await signedIn(world, mine);
    const rows = await account.listed(mine);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ cli: 'signed-in', said: expect.stringMatching(said) as string });
    expect(await account.listed(theirs)).toEqual([]);
    expect((await account.end(theirs, rows[0]!.id)).status).toBe(404);
    expect(await account.listed(mine)).toEqual(rows);
  });

  it.each(EACH_WAY)('stops the CLI signed in %s at once when its person ends it there: at root, for a new Koala token, and for the one it already holds', async (_way, signedIn) => {
    await world.signIn.register();
    const account = rootShowsTheAccount(world);
    const jar = await browserOf(world, 'u1');
    const tokens = await signedIn(world, jar);
    const held = await cli().koalaToken(tokens.accessToken, 'inst-u1');
    const koalasAtRoot = (): Promise<Response> => fetch(`${world.root.url}/api/instances/mine`, { headers: { authorization: `Bearer ${tokens.accessToken}` } });
    expect([(await atTheKoala(held)).status, (await koalasAtRoot()).status]).toEqual([200, 200]);

    expect((await account.end(jar, (await account.listed(jar))[0]!.id)).status).toBe(200);
    await world.provider.deliverLogouts();

    expect((await koalasAtRoot()).status).toBe(401);
    await expect(cli().refresh(tokens.refreshToken)).rejects.toMatchObject({ error: 'invalid_grant' });
    await expect(cli().koalaToken(tokens.accessToken, 'inst-u1')).rejects.toMatchObject({ error: 'invalid_grant' });
    const refused = await atTheKoala(held);
    expect([refused.status, await refused.json()]).toEqual([401, { error: expect.stringContaining('this sign-in of the CLI has ended at root; run koala login again') as string }]);
    expect(await account.listed(jar)).toMatchObject([{ cli: 'ended' }]);
  });

  it('ends that one sign-in alone: the CLI on another computer and the person\'s browsers stay signed in', async () => {
    await world.signIn.register();
    const account = rootShowsTheAccount(world);
    const { instanceJar, rootJar } = await world.signInAs('u1');
    await cliSignedInFrom(world, rootJar);
    const [here] = await account.listed(rootJar);
    const there = await cliSignedInFrom(world, rootJar);
    const held = await cli().koalaToken(there.accessToken, 'inst-u1');
    await account.end(rootJar, here!.id);
    await world.provider.deliverLogouts();
    expect((await account.listed(rootJar)).map((row) => [row.id === here!.id, row.cli]).sort()).toEqual([[false, 'signed-in'], [true, 'ended']]);
    expect((await atTheKoala(held)).status).toBe(200);
    expect((await atTheKoala(await cli().koalaToken(there.accessToken, 'inst-u1'))).status).toBe(200);
    expect((await world.whoami(instanceJar)).status).toBe(200);
  });

  it('refuses the token held for a Koala shared with the person too', async () => {
    await world.signIn.register();
    await joinedProject(world, 'u2', 'p1');
    const account = rootShowsTheAccount(world);
    const jar = await browserOf(world, 'u2');
    const held = await cli().koalaToken((await cliSignedInFrom(world, jar)).accessToken, 'inst-u1');
    expect((await atTheKoala(held)).status).toBe(200);
    await account.end(jar, (await account.listed(jar))[0]!.id);
    await world.provider.deliverLogouts();
    expect((await atTheKoala(held)).status).toBe(401);
  });

  it('shows one that koala logout or signing out everywhere ended as ended', async () => {
    const account = rootShowsTheAccount(world);
    const jar = await browserOf(world, 'u1');
    await cli().revoke((await cliSignedInFrom(world, jar)).refreshToken);
    expect((await account.listed(jar)).map((row) => row.cli)).toEqual(['ended']);
    await cliSignedInWithACode(world, jar);
    await world.provider.revoke({ personId: 'u1', at: world.revokedAt(), because: 'signed-out-everywhere' });
    const again = await browserOf(world, 'u1');
    expect((await account.listed(again)).map((row) => row.cli)).toEqual(['ended', 'ended']);
  });

  it.each(EACH_WAY)('signs no CLI in %s when the sign-in could not be written down', async (_way, signedIn) => {
    const jar = await browserOf(world, 'u1');
    const { accounts } = world.rootDb;
    const write = accounts.addSecurityEvent.bind(accounts);
    accounts.addSecurityEvent = async () => { throw new Error('the store did not answer'); };
    await expect(signedIn(world, jar)).rejects.toThrow();
    accounts.addSecurityEvent = write;
    expect((await world.rootDb.instances.oidcGrantsOf('u1')).filter((grant) => grant.clientId === CLI_CLIENT_ID)).toEqual([]);
  });
}

export function theCliThroughRoot<S extends Served>(world: SignInWorld<S>): void {
  describe('the Koala CLI as a public client of root', () => {
    cliSignsInThroughRoot(world);
  });

  describe('the CLI\'s sign-ins in the account\'s Security list', () => {
    cliInTheSecurityList(world);
  });

  describe('root\'s API as the Koala CLI reaches it', () => {
    cliReachesRoot(world);
  });

  describe('the Koala token the CLI takes from root for the person it acts for', () => {
    cliReachesAKoala(world);
  });
}

function cliSignsInThroughRoot<S extends Served>(world: SignInWorld<S>): void {
  it('signs a person in through the browser they are signed in to root with, and keeps who they are', async () => {
    const tokens = await cliSignedInFrom(world, await browserOf(world, 'u1'));
    expect(tokens.person).toEqual({ id: 'u1', email: 'u1@example.com' });
    const renewed = await new CliClient({ rootUrl: world.root.url }).refresh(tokens.refreshToken);
    expect(renewed.person).toEqual(tokens.person);
    expect(renewed.refreshToken).not.toBe(tokens.refreshToken);
  });

  const grantsOfTheCli = async (person: string): Promise<number> => (await world.rootDb.instances.oidcGrantsOf(person)).filter((grant) => grant.clientId === CLI_CLIENT_ID).length;

  it('asks the person in their browser before it lets a program on their computer in, naming the CLI and who it would act as, every time it signs in', async () => {
    const jar = await browserOf(world, 'u1');
    for (const already of [0, 1]) {
      const session = await new CliClient({ rootUrl: world.root.url }).startLoopback(4517);
      const asking = await visit(jar, session.authorizeUrl);
      expect([asking.status, asking.url.origin]).toEqual([200, new URL(world.root.url).origin]);
      for (const named of ['The Koala CLI', 'u1@example.com']) expect(asking.html).toContain(named);
      worksUnderItsPolicy(asking);
      expect(asking.policy).toContain("form-action 'self' http://127.0.0.1:4517");
      expect(await grantsOfTheCli('u1')).toBe(already);
      expect((await session.finish((await submit(jar, asking, { answer: 'allow' })).url)).person.id).toBe('u1');
    }
  });

  it('gives the CLI nothing when the person refuses it in their browser, and the CLI says it was refused', async () => {
    const jar = await browserOf(world, 'u1');
    const session = await new CliClient({ rootUrl: world.root.url }).startLoopback(4517);
    const refused = await submit(jar, await visit(jar, session.authorizeUrl), { answer: 'refuse' });
    expect(refused.url.port).toBe('4517');
    await expect(session.finish(refused.url)).rejects.toThrow("the sign-in was refused on root's page");
    expect(await grantsOfTheCli('u1')).toBe(0);
  });

  it('takes only an answer the page gives, once: anything else is refused and lets nothing in', async () => {
    const jar = await browserOf(world, 'u1');
    const session = await new CliClient({ rootUrl: world.root.url }).startLoopback(4517);
    const asking = await visit(jar, session.authorizeUrl);
    expect((await submit(jar, asking)).status).toBe(400);
    expect((await submit(new Map(), asking, { answer: 'allow' })).status).toBe(410);
    expect(await grantsOfTheCli('u1')).toBe(0);
    expect((await submit(jar, asking, { answer: 'allow' })).url.port).toBe('4517');
    expect((await submit(jar, asking, { answer: 'allow' })).status).toBe(410);
  });

  it('still asks when the password is given again on the way: signing in is not agreeing', async () => {
    const jar = await browserOf(world, 'u1');
    const session = await new CliClient({ rootUrl: world.root.url }).startLoopback(4517);
    const asking = await visit(jar, session.authorizeUrl);
    const signedIn = await fetch(new URL(`${asking.url.pathname}/login`, world.root.url), { method: 'POST', headers: { 'content-type': 'application/json', cookie: cookieOf(jar) }, body: JSON.stringify({ email: 'u1@example.com', password: SIGN_IN_PASSWORD }) });
    remember(jar, signedIn);
    const { next } = await signedIn.json() as { next: string };
    expect(await visit(jar, new URL(next, world.root.url))).toMatchObject({ status: 200, html: expect.stringContaining('The Koala CLI') as string });
    expect(await grantsOfTheCli('u1')).toBe(0);
  });

  it('signs a person in with a code: root\'s page says what is asking, with the code and from where, and the CLI has its sign-in once they allow it', async () => {
    const cli = new CliClient({ rootUrl: world.root.url });
    const device = await cli.startDevice();
    expect(device.expires_in).toBe(24 * 60 * 60);
    const jar = await browserOf(world, 'u1');
    const asking = await openedFrom(jar, device);
    expect(asking.status).toBe(200);
    expect(asking.html).toContain('The Koala CLI');
    expect(asking.html).toContain(device.user_code);
    expect(asking.html).toMatch(/asked from/i);
    const done = await submit(jar, asking);
    worksUnderItsPolicy(done);
    expect(done).toMatchObject({ status: 200, html: expect.stringMatching(/signed in/i) as string });
    expect((await polled(cli, device)).person).toEqual({ id: 'u1', email: 'u1@example.com' });
  });

  it('lets a person who types the code and is not signed in to root yet sign in on the way', async () => {
    const cli = new CliClient({ rootUrl: world.root.url });
    const device = await cli.startDevice();
    await browserOf(world, 'u2');
    const jar: Jar = new Map();
    const typing = await visit(jar, device.verification_uri);
    worksUnderItsPolicy(typing);
    expect(typing.html).toContain('name="user_code"');
    const toSignIn = await submit(jar, await submit(jar, typing, { user_code: device.user_code.toLowerCase() }));
    const resume = toSignIn.url.searchParams.get('resume')!;
    expect(resume.startsWith(`${INTERACTION_PATH}/`)).toBe(true);
    const signedIn = await fetch(`${world.root.url}${resume}/login`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: cookieOf(jar) }, body: JSON.stringify({ email: 'u2@example.com', password: SIGN_IN_PASSWORD }) });
    remember(jar, signedIn);
    const { next } = await signedIn.json() as { next: string };
    expect(await visit(jar, new URL(next, world.root.url))).toMatchObject({ status: 200, html: expect.stringMatching(/signed in/i) as string });
    expect((await polled(cli, device)).person.id).toBe('u2');
  });

  it('ends the CLI\'s wait when the person refuses it on root\'s page, and says so there', async () => {
    const cli = new CliClient({ rootUrl: world.root.url });
    const device = await cli.startDevice();
    const jar = await browserOf(world, 'u1');
    const asking = await openedFrom(jar, device);
    expect(asking.html).toMatch(/<button[^>]*name="abort"[^>]*value="yes"/);
    const refused = await submit(jar, asking, { abort: 'yes' });
    expect(refused.html).toMatch(/refused/i);
    await expect(polled(cli, device)).rejects.toThrow("the sign-in was refused on root's page");
  });

  it('answers a code nobody was given as a failed guess, which root\'s limit on guesses counts', async () => {
    const jar: Jar = new Map();
    const wrong = await submit(jar, await visit(jar, `${world.root.url}/oidc/device`), { user_code: 'BCDF-GHJK' });
    expect(wrong).toMatchObject({ status: 400, html: expect.stringMatching(/no sign-in is waiting/i) as string });
    worksUnderItsPolicy(wrong);
  });
}

export function rootServesTheCli<S extends Served>(world: SignInWorld<S>): void {
  const { root, rootDb, rootAuth, provider } = world;
  const people = new People({
    store: rootDb.accounts, principalFor: rootAuth.principalFor, provider, changed: () => undefined, rootUrl: root.url,
  });
  const identity = new IdentityService({ role: 'root', signing: rootSigning }, rootDb);
  root.app.use('/api', rootAuth.requireAuth);
  root.app.use('/api/people', peopleRouter({ people, standingOf: (instanceId) => identity.standingOf(instanceId) }));
  root.app.use('/api/instances', instancesRouter({ instances: world.rootService, chart: async () => '' }));
  root.app.use('/api/auth/sessions/end-others', (_req, res) => { res.json({ ended: true }); });
}

function cliReachesRoot<S extends Served>(world: SignInWorld<S>): void {
  const atRoot = (path: string, token: string, method = 'GET'): Promise<Response> => fetch(`${world.root.url}/api${path}`, { method, headers: { authorization: `Bearer ${token}` } });

  it('tells the CLI which Koalas its person reaches, theirs and those shared with them, with their addresses', async () => {
    rootServesTheCli(world);
    await world.signIn.register();
    await joinedProject(world, 'u2', 'p1');
    const [owner, guest] = [await cliSignedInFrom(world, await browserOf(world, 'u1')), await cliSignedInFrom(world, await browserOf(world, 'u2'))];
    expect(await (await atRoot('/instances/mine', owner.accessToken)).json()).toMatchObject({ instance: { id: 'inst-u1', url: world.instance.url } });
    expect(await (await atRoot('/instances/mine', guest.accessToken)).json()).toMatchObject({ instance: null });
    expect(await (await atRoot('/people/projects', guest.accessToken)).json()).toEqual({
      projects: [{ instanceId: 'inst-u1', projectId: 'p1', name: 'p1', ownerEmail: 'u1@example.com', open: true, koalaAddress: world.instance.url }], apps: [],
    });
  });

  it('refuses at root a sign-in that has ended, one root did not make, and a Koala\'s token', async () => {
    rootServesTheCli(world);
    await world.signIn.register();
    const cli = new CliClient({ rootUrl: world.root.url });
    const tokens = await cliSignedInFrom(world, await browserOf(world, 'u1'));
    for (const token of ['made-up', tokens.refreshToken, await cli.koalaToken(tokens.accessToken, 'inst-u1')]) expect((await atRoot('/instances/mine', token)).status).toBe(401);
    await cli.revoke(tokens.refreshToken);
    const ended = await atRoot('/instances/mine', tokens.accessToken);
    expect(ended.status).toBe(401);
    expect(await ended.json()).toEqual({ error: 'Unauthorized: this sign-in of the CLI has ended at root; run koala login again' });
  });

  it('keeps the account itself, and the operator\'s work, to the browser: the CLI reads what it lists and nothing more', async () => {
    rootServesTheCli(world);
    const u1 = (await world.rootDb.accounts.getUserById('u1'))!;
    await world.rootDb.accounts.saveUser({ ...u1, roles: ['operator'] });
    const { accessToken } = await cliSignedInFrom(world, await browserOf(world, 'u1'));
    for (const [method, path] of [['POST', '/auth/sessions/end-others'], ['DELETE', '/people/projects'], ['GET', '/instances'], ['GET', '/instances/mine/x']] as const) {
      const refused = await atRoot(path, accessToken, method);
      expect([path, refused.status, await refused.json()]).toEqual([path, 403, { error: 'the CLI cannot do that at root; do it in your browser, signed in to root' }]);
    }
  });

  it('opens no browser session: a CLI\'s token does not pass root\'s own sign-in', async () => {
    const { accessToken } = await cliSignedInFrom(world, await browserOf(world, 'u1'));
    const asking = await new CliClient({ rootUrl: world.root.url }).startLoopback(4517);
    const jar: Jar = new Map();
    const started = await fetch(asking.authorizeUrl, { redirect: 'manual', headers: { authorization: `Bearer ${accessToken}` } });
    remember(jar, started);
    const interaction = new URL(started.headers.get('location')!, world.root.url);
    const answer = await fetch(interaction, { redirect: 'manual', headers: { authorization: `Bearer ${accessToken}`, cookie: cookieOf(jar) } });
    expect(new URL(answer.headers.get('location')!, world.root.url).searchParams.get('resume')).toBe(interaction.pathname);
  });
}

function cliReachesAKoala<S extends Served>(world: SignInWorld<S>): void {
  const cli = (): CliClient => new CliClient({ rootUrl: world.root.url });
  const asBearer = (token: string): Promise<Response> => fetch(`${world.instance.url}/api/whoami`, { headers: { authorization: `Bearer ${token}` } });
  const saidBy = async (answer: Response): Promise<{ status: number; error?: string }> => ({ status: answer.status, ...(await answer.json() as { error?: string }) });
  const revoked = async (event: Pick<AccessRevoked, 'because'>): Promise<void> => {
    await world.provider.revoke({ personId: 'u1', at: world.revokedAt(), ...event });
    await world.provider.deliverLogouts();
  };

  it('lets the owner take a five-minute token to their own Koala and act there as themselves', async () => {
    await world.signIn.register();
    const token = await cli().koalaToken((await cliSignedInFrom(world, await browserOf(world, 'u1'))).accessToken, 'inst-u1');
    const claims = decodeJwt(token);
    expect([claims.sub, claims.aud, claims.scope, claims.exp! - claims.iat!]).toEqual(['u1', runResourceOf('inst-u1'), 'koala:cli', 300]);
    const me = await asBearer(token);
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ id: 'u1', claims: claimsFor({ id: 'u1' }, { kind: 'instance', owner: 'u1' }) });
  });

  it('lets a collaborator in who never opened the web, with their own claims and none of the owner\'s', async () => {
    await world.signIn.register();
    await joinedProject(world, 'u2', 'p1');
    const me = await asBearer(await cli().koalaToken((await cliSignedInFrom(world, await browserOf(world, 'u2'))).accessToken, 'inst-u1'));
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ id: 'u2', claims: claimsFor({ id: 'u2' }, { kind: 'instance', owner: 'u1' }, { projects: [{ project: 'p1' }], apps: [] }) });
    expect(await world.instanceDb.accounts.getUserById('u2')).toMatchObject({ id: 'u2', email: 'u2@example.com' });
  });

  it('answers a Koala nobody shared exactly as one that does not exist, naming no one', async () => {
    await world.signIn.register();
    const { accessToken } = await cliSignedInFrom(world, await browserOf(world, 'u2'));
    const refusalOf = (koalaId: string): Promise<string> => cli().koalaToken(accessToken, koalaId).then(() => 'a token', (err: Error) => err.message);
    const [notShared, notThere] = [await refusalOf('inst-u1'), await refusalOf('inst-none')];
    expect(notShared).toMatch(/no Koala .* that is yours or shared with you/);
    expect(notThere).toBe(notShared);
    expect(notShared).not.toContain('u1');
  });

  it('sends a person who holds only an app there to the browser, as their browser is sent past the Koala to the app', async () => {
    await world.signIn.register();
    await sharedApp(world, 'u2', 'media', 'user');
    const { accessToken } = await cliSignedInFrom(world, await browserOf(world, 'u2'));
    await expect(cli().koalaToken(accessToken, 'inst-u1')).rejects.toThrow(/only apps on that Koala are shared with you/);
  });

  it('gives no Koala token for a sign-in that koala logout ended, and leaves the other computer signed in from the same browser alone', async () => {
    await world.signIn.register();
    const jar = await browserOf(world, 'u1');
    const here = await cliSignedInFrom(world, jar);
    const there = await cliSignedInFrom(world, jar);
    const grants = async () => (await world.rootDb.instances.oidcGrantsOf('u1')).filter((grant) => grant.clientId === CLI_CLIENT_ID);
    expect(await grants()).toHaveLength(2);
    await cli().revoke(here.refreshToken);
    expect(await grants()).toHaveLength(1);
    await expect(cli().koalaToken(here.accessToken, 'inst-u1')).rejects.toMatchObject({ name: 'CliRefused', error: 'invalid_grant' });
    await expect(cli().refresh(here.refreshToken)).rejects.toMatchObject({ error: 'invalid_grant' });
    expect((await asBearer(await cli().koalaToken(there.accessToken, 'inst-u1'))).status).toBe(200);
  });

  it.each(['signed-out-everywhere', 'password-or-2fa'] as const)('ends the CLI everywhere at once when the person\'s access is revoked (%s): no new Koala token, and the one it holds is refused', async (because) => {
    await world.signIn.register();
    const tokens = await cliSignedInFrom(world, await browserOf(world, 'u1'));
    const held = await cli().koalaToken(tokens.accessToken, 'inst-u1');
    expect((await asBearer(held)).status).toBe(200);
    await revoked({ because });
    await expect(cli().koalaToken(tokens.accessToken, 'inst-u1')).rejects.toMatchObject({ error: 'invalid_grant' });
    await expect(cli().refresh(tokens.refreshToken)).rejects.toMatchObject({ error: 'invalid_grant' });
    expect(await saidBy(await asBearer(held))).toMatchObject({ status: 401, error: expect.stringMatching(/before your sessions were revoked/) as string });
    const left = (await world.rootDb.instances.oidcGrantsOf('u1')).filter((grant) => grant.clientId === 'koala-cli');
    expect(left).toEqual([]);
  });

  it('refuses the token a removed collaborator still holds, before it runs out', async () => {
    await world.signIn.register();
    await joinedProject(world, 'u2', 'p1');
    const tokens = await cliSignedInFrom(world, await browserOf(world, 'u2'));
    const held = await cli().koalaToken(tokens.accessToken, 'inst-u1');
    expect((await asBearer(held)).status).toBe(200);
    const [share] = await world.rootDb.accounts.shares({ personId: 'u2' });
    await world.rootDb.accounts.removeShare(share!);
    await world.provider.removedFrom(share!, world.revokedAt());
    await world.provider.deliverLogouts();
    expect((await asBearer(held)).status).toBe(401);
    await expect(cli().koalaToken(tokens.accessToken, 'inst-u1')).rejects.toThrow(/no Koala .* that is yours or shared with you/);
  });

  const identityOf = async (person: string): Promise<{ identity: string; refresh: string }> => {
    let given: { id_token?: string; refresh_token?: string } = {};
    const watching: typeof fetch = async (input, init) => {
      const answer = await fetch(input, init);
      if (String(input).endsWith('/token')) given = await answer.clone().json() as typeof given;
      return answer;
    };
    const session = await new CliClient({ rootUrl: world.root.url, reach: watching }).startLoopback(4517);
    await session.finish((await allowedAtRoot(await browserOf(world, person), session.authorizeUrl)).url);
    return { identity: given.id_token!, refresh: given.refresh_token! };
  };
  const exchangedIdentity = (identity: string, koalaId: string): Promise<Response> => fetch(`${world.root.url}/oidc/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: TOKEN_EXCHANGE, client_id: CLI_CLIENT_ID, subject_token: identity, subject_token_type: 'urn:ietf:params:oauth:token-type:id_token', resource: runResourceOf(koalaId) }).toString(),
  });

  it('gives nothing for an identity, which outlives the sign-in it came with', async () => {
    await world.signIn.register();
    const { identity, refresh } = await identityOf('u1');
    await cli().revoke(refresh);
    expect((await exchangedIdentity(identity, 'inst-u1')).status).toBe(400);
    await revoked({ because: 'signed-out-everywhere' });
    expect((await exchangedIdentity(identity, 'inst-u1')).status).toBe(400);
  });

  it('takes nothing but the CLI\'s own live access token in exchange', async () => {
    await world.signIn.register();
    const tokens = await cliSignedInFrom(world, await browserOf(world, 'u1'));
    for (const presented of [tokens.refreshToken, 'made-up', await cli().koalaToken(tokens.accessToken, 'inst-u1')]) {
      await expect(cli().koalaToken(presented, 'inst-u1')).rejects.toMatchObject({ error: 'invalid_grant' });
    }
  });

  it('leaves a person\'s record here as another change just made it when their CLI asks again', async () => {
    await world.signIn.register();
    const token = await cli().koalaToken((await cliSignedInFrom(world, await browserOf(world, 'u1'))).accessToken, 'inst-u1');
    expect((await asBearer(token)).status).toBe(200);
    const { accounts } = world.instanceDb;
    const read = accounts.getUserById.bind(accounts);
    accounts.getUserById = async (id) => {
      const before = await read(id);
      accounts.getUserById = read;
      await accounts.saveUser({ ...before!, defaultModelId: 'changed-meanwhile' });
      return before;
    };
    expect((await asBearer(token)).status).toBe(200);
    expect(await read('u1')).toMatchObject({ defaultModelId: 'changed-meanwhile' });
  });
}
