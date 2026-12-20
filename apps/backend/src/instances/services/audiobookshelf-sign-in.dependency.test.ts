import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { localCommands, untilFound, waiting } from '@koala/provision';
import { containerProvider, throwawayLabel, type ContainerContext, type ContainerProvider } from '@koala/provision/testing';
import { decryptValue, looksEncrypted, type Claim, type DeploymentMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { AUDIOBOOKSHELF_SPEC } from '../../infrastructure/lib/app-spec.js';
import { BUILT_IN_APP_SIGN_IN } from '../../infrastructure/index.js';
import { rootOnLoopback, type RootOnLoopback } from '../testing/root-on-loopback.js';
import { cookieOf, remember, type Jar } from '../testing/through-root.js';
import { APP_APIS, type AppHttp } from './app-apis.js';
import { AppSignIn } from './AppSignIn.js';

const INSTANCE = 'inst-books';
const OWNER = { id: 'owner-books', email: 'owner@example.com', emailVerified: true, twoFactorEnabled: false, createdAt: '2026-12-20T00:00:00.000Z' };
const LISTENER = { ...OWNER, id: 'listener-books', email: 'lee@example.com' };
const STRANGER = { ...OWNER, id: 'stranger-books', email: 'sam@example.com' };
const DEPLOYMENT = 'dep-books';
const REDIRECTS = (BUILT_IN_APP_SIGN_IN.audiobookshelf as { oidc: { redirectPaths: readonly string[] } }).oidc.redirectPaths;

const ctx: ContainerContext = { commands: localCommands(process.env) };
const quiet = { line: () => undefined };
let signingIn = OWNER.id;
let root: RootOnLoopback | undefined;
let books: ContainerProvider | undefined;
let booksAt = '';
let rootDb!: ReturnType<typeof memoryDatabase>;
let appSignIn!: AppSignIn;

const atBooks: AppHttp = (path, init) => fetch(`${booksAt}${path}`, init);
const reachBooks = { exec: async () => { throw new Error('Audiobookshelf is reached through its API, never a command'); }, at: async () => atBooks };

async function setUp(): Promise<void> {
  const ensured = await appSignIn.ensure(DEPLOYMENT);
  if (!ensured || 'waiting' in ensured) throw new Error(`the exposed Audiobookshelf got no sign-in: ${JSON.stringify(ensured)}`);
  await appSignIn.applyAfterReady(DEPLOYMENT, ensured.bundle, reachBooks);
}

async function share(personId: string, email: string, as: string): Promise<void> {
  const code = `h-${personId}-${randomUUID()}`;
  await rootDb.accounts.saveInvite({ id: `i-${code}`, codeHash: code, createdBy: OWNER.id, createdAt: '2026-12-20T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', email, app: { instanceId: INSTANCE, app: DEPLOYMENT, name: 'books', as } });
  if (!(await rootDb.accounts.joinByInvite(code, personId, '2026-12-20T01:00:00.000Z'))) throw new Error(`${personId} could not join the shared Audiobookshelf`);
}

const claimsOf = (as?: string): Claim[] => [{ role: 'person' }, ...(as ? [{ role: 'app' as const, app: DEPLOYMENT, as }] : [])];

interface Landed { accessToken: string; refresh: string }

async function signInToBooks(who: string): Promise<Landed | { refused: string }> {
  signingIn = who;
  const booksJar: Jar = new Map();
  const rootJar: Jar = new Map();
  const follow = async (at: string): Promise<string> => {
    const onBooks = at.startsWith(booksAt);
    const jar = onBooks ? booksJar : rootJar;
    const res = await fetch(at, { redirect: 'manual', headers: jar.size ? { cookie: cookieOf(jar) } : {} });
    remember(jar, res);
    const location = res.headers.get('location');
    if (!location || ![302, 303].includes(res.status)) throw new Error(`${at} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const next = new URL(location, at).toString();
    return onBooks && new URL(at).pathname === '/auth/openid/callback' ? next : follow(next);
  };
  const landed = new URL(await follow(`${booksAt}/auth/openid?callback=${encodeURIComponent(`${booksAt}/audiobookshelf/login`)}`));
  const accessToken = landed.searchParams.get('accessToken');
  const refresh = booksJar.get('refresh_token');
  return accessToken && refresh ? { accessToken, refresh } : { refused: landed.toString() };
}

interface BooksPerson { id: string; username: string; type: string; isActive: boolean }

const me = async (landed: Landed): Promise<BooksPerson | number> => {
  const res = await fetch(`${booksAt}/api/me`, { headers: { authorization: `Bearer ${landed.accessToken}` } });
  return res.ok ? (await res.json()) as BooksPerson : res.status;
};

const refreshed = async (landed: Landed): Promise<number> =>
  (await fetch(`${booksAt}/auth/refresh`, { method: 'POST', headers: { cookie: `refresh_token=${landed.refresh}` } })).status;

async function held(field: 'appAdminPassword' | 'appApiKey'): Promise<string> {
  const value = (await rootDb.infrastructure.getDeployments()).find((one) => one.id === DEPLOYMENT)?.[field];
  if (typeof value !== 'string' || !value) throw new Error(`Koala keeps no ${field} for Audiobookshelf`);
  return looksEncrypted(value) ? decryptValue(value, root!.dataKey) : value;
}

async function accounts(): Promise<BooksPerson[]> {
  const res = await fetch(`${booksAt}/api/users`, { headers: { authorization: `Bearer ${await held('appApiKey')}` } });
  return ((await res.json()) as { users: BooksPerson[] }).users;
}

const landedAs = async (who: string): Promise<{ landed: Landed; person: BooksPerson }> => {
  const landed = await signInToBooks(who);
  if (!('accessToken' in landed)) throw new Error(`${who} could not sign in to Audiobookshelf: ${landed.refused}`);
  const person = await me(landed);
  if (typeof person === 'number') throw new Error(`Audiobookshelf did not know ${who} right after they signed in: ${person}`);
  return { landed, person };
};

beforeAll(async () => {
  const booksPort = await portToHandOn();
  booksAt = `http://books.localhost:${booksPort}`;
  rootDb = memoryDatabase();
  for (const person of [OWNER, LISTENER, STRANGER]) await rootDb.accounts.saveUser(person);

  root = await rootOnLoopback(rootDb, 'audiobookshelf-dependency-proof-cookie-key', () => signingIn);
  const { rp, rootUrl, issuer, dataKey } = root;

  const dep: DeploymentMetadata = {
    id: DEPLOYMENT, name: 'books', clusterId: 'c1', ownerId: OWNER.id, strategy: 'native', appType: 'audiobookshelf', status: 'running',
    isExposedLocally: true, localExposureUrl: booksAt,
  };
  await rootDb.infrastructure.saveDeployment(dep);
  const redirectsOf = (hosts: readonly string[]) => hosts.flatMap((host) => REDIRECTS.map((path) => `${host.replace(/\/+$/, '')}${path}`));
  appSignIn = new AppSignIn({
    db: rootDb,
    rootUrl,
    dataKey,
    apis: APP_APIS,
    clients: {
      create: async (input) => {
        if (input.kind !== 'app-sso') throw new Error('Audiobookshelf signs people in, so its client is an app-sso one');
        const created = await rp.createAppClient({ instanceId: INSTANCE, ownerId: OWNER.id, deploymentId: input.deploymentId, kind: 'app-sso', name: input.name, appType: input.appType, authMethod: 'client_secret_basic', redirectUris: redirectsOf(input.hosts) });
        return { ...created, issuer, tokenEndpoint: `${issuer}/token` };
      },
      updateHosts: async (clientId, hosts, about) => {
        const updated = await rp.updateAppSignInClient(INSTANCE, clientId, { redirectUris: redirectsOf(hosts), projectId: about.projectId, backchannelLogoutUri: undefined });
        if (!updated) throw new Error('the Audiobookshelf client is gone');
        return updated;
      },
      revokeForDeployment: async (deploymentId) => { await rp.revokeDeploymentAppClients(INSTANCE, deploymentId); },
    },
  });

  books = containerProvider({
    name: `koala-books-${randomUUID().slice(0, 8)}`,
    image: AUDIOBOOKSHELF_SPEC.image,
    run: [...throwawayLabel(), '--network', 'host', '-e', `PORT=${booksPort}`, '-e', 'HOST=127.0.0.1'],
    publish: [],
  });
  await books.start(ctx, quiet);
  await untilFound('Audiobookshelf answering', async () => {
    const answered = await fetch(`${booksAt}/healthcheck`).catch((err: Error & { cause?: { code?: string } }) => {
      if (err.cause?.code === 'ECONNREFUSED') return undefined;
      throw err;
    });
    if (!answered) return waiting('Audiobookshelf is not listening yet');
    return answered.ok ? true : waiting(`its health check answered ${answered.status}`);
  }, () => books!.ended(ctx, quiet));
  await setUp();
});

afterAll(async () => {
  if (books?.remove) await books.remove(ctx, quiet);
  if (root) await root.close();
});

describe('the pinned Audiobookshelf, signed in to through a real root by its own OpenID Connect, as Koala sets it up through its API', () => {
  it('takes root as its only way in once Koala set it up, its own password sign-in turned off, and is the same after the set-up runs again', async () => {
    await setUp();
    const status = (await (await fetch(`${booksAt}/status`)).json()) as { isInit: boolean; authMethods: string[] };
    expect(status).toMatchObject({ isInit: true, authMethods: ['openid'] });
    const password = await held('appAdminPassword');
    const local = await fetch(`${booksAt}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'koala', password }) });
    expect(local.ok).toBe(false);
  });

  it('lands the owner in it as themselves, an admin, the first time they sign in through root', async () => {
    const { person } = await landedAs(OWNER.id);
    expect(person).toMatchObject({ username: OWNER.email, type: 'admin', isActive: true });
  });

  it('lands someone it is shared with as an ordinary user, the role their share names, and finds the same account the next time', async () => {
    await share(LISTENER.id, LISTENER.email, 'user');
    const first = await landedAs(LISTENER.id);
    expect(first.person).toMatchObject({ username: LISTENER.email, type: 'user', isActive: true });
    expect((await landedAs(LISTENER.id)).person.id).toBe(first.person.id);
  });

  it('refuses a stranger: root does not sign them in to it, and it makes them no account', async () => {
    expect(await signInToBooks(STRANGER.id)).toEqual({ refused: expect.stringContaining('/login?error=') as unknown });
    expect((await accounts()).map((one) => one.username)).not.toContain(STRANGER.email);
  });

  it('ends someone\'s open session at once when their role on it is lowered, and lets them back in with the lower role', async () => {
    await rootDb.accounts.setShareRole({ instanceId: INSTANCE, to: { kind: 'app', id: DEPLOYMENT }, personId: LISTENER.id }, { as: 'admin' });
    await appSignIn.admitted({ sub: LISTENER.id, claims: claimsOf('admin') }, reachBooks.at);
    const admin = await landedAs(LISTENER.id);
    expect(admin.person.type).toBe('admin');

    await rootDb.accounts.setShareRole({ instanceId: INSTANCE, to: { kind: 'app', id: DEPLOYMENT }, personId: LISTENER.id }, { as: 'user' });
    await appSignIn.revoked({ personId: LISTENER.id, because: 'app-role-lowered', appId: DEPLOYMENT, at: new Date().toISOString() }, reachBooks);
    expect(await me(admin.landed)).toBe(401);
    expect(await refreshed(admin.landed)).toBe(401);

    await appSignIn.admitted({ sub: LISTENER.id, claims: claimsOf('user') }, reachBooks.at);
    expect(await me(admin.landed)).toMatchObject({ type: 'user' });
    const back = await landedAs(LISTENER.id);
    expect(back.person).toMatchObject({ id: admin.person.id, type: 'user' });
  });

  it('ends a removed person\'s open session at once and disables their account with its data kept; shared again, they find the same account', async () => {
    const held = await landedAs(LISTENER.id);
    await rootDb.accounts.removeShare({ instanceId: INSTANCE, to: { kind: 'app', id: DEPLOYMENT }, personId: LISTENER.id });
    await appSignIn.revoked({ personId: LISTENER.id, because: 'removed-from-app', appId: DEPLOYMENT, at: new Date().toISOString() }, reachBooks);

    expect(await me(held.landed)).toBe(401);
    expect(await refreshed(held.landed)).toBe(401);
    expect((await accounts()).find((one) => one.username === LISTENER.email)).toMatchObject({ id: held.person.id, isActive: false });
    expect(await signInToBooks(LISTENER.id)).toEqual({ refused: expect.stringContaining('/login?error=') as unknown });
    await appSignIn.admitted({ sub: LISTENER.id, claims: claimsOf() }, reachBooks.at);
    expect((await accounts()).find((one) => one.username === LISTENER.email)).toMatchObject({ isActive: false });

    await share(LISTENER.id, LISTENER.email, 'user');
    await appSignIn.admitted({ sub: LISTENER.id, claims: claimsOf('user') }, reachBooks.at);
    expect((await landedAs(LISTENER.id)).person).toMatchObject({ id: held.person.id, type: 'user', isActive: true });
  });

  it('ends the owner\'s session there when they sign out everywhere, and lets them back in as its admin at their next sign-in to the Koala', async () => {
    const held = await landedAs(OWNER.id);
    await appSignIn.revoked({ personId: OWNER.id, because: 'signed-out-everywhere', at: new Date().toISOString() }, reachBooks);
    expect(await me(held.landed)).toBe(401);
    await appSignIn.admitted({ sub: OWNER.id, claims: claimsOf() }, reachBooks.at);
    expect((await landedAs(OWNER.id)).person).toMatchObject({ id: held.person.id, type: 'admin' });
  });

  it('says on the app\'s page that it could not end the sessions of someone whose email changed at root, since Audiobookshelf shows no account\'s subject, rather than ending nothing quietly', async () => {
    const mover = { ...OWNER, id: 'mover-books', email: 'mo@example.com' };
    await rootDb.accounts.saveUser(mover);
    await share(mover.id, mover.email, 'user');
    const held = await landedAs(mover.id);
    await rootDb.accounts.saveUser({ ...mover, email: 'mo@example.org' });

    await expect(appSignIn.revoked({ personId: mover.id, because: 'signed-out-everywhere', at: new Date().toISOString() }, reachBooks))
      .rejects.toThrow('accounts made through root under mo@example.com, which this Koala knows nobody by');
    expect((await rootDb.infrastructure.getDeployments()).find((one) => one.id === DEPLOYMENT)).toMatchObject({
      signInStatus: 'failed',
      signInReason: expect.stringContaining('mo@example.org\'s sessions could not be ended in books: Audiobookshelf has no account under mo@example.org') as unknown,
    });
    expect(await me(held.landed)).toMatchObject({ id: held.person.id, isActive: true });
  });
});
