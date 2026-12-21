import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { localCommands, untilFound, waiting } from '@koala/provision';
import { containerProvider, throwawayLabel, type ContainerContext, type ContainerProvider } from '@koala/provision/testing';
import {
  IMMICH_CACHE_IMAGE, IMMICH_DATABASE_IMAGE, IMMICH_ML_IMAGES, IMMICH_SERVER_IMAGE, immichCacheCommand, immichDatabaseCommand, immichDatabaseEnv, immichMlEnv, immichServerEnv,
} from 'cdktf-infra/immich-images';
import type { DeploymentMetadata, Share } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { BUILT_IN_APP_SIGN_IN } from '../../infrastructure/index.js';
import { backchannelLogoutUriOf } from '../lib/oidc.js';
import { rootOnLoopback, type RootOnLoopback } from '../testing/root-on-loopback.js';
import { cookieOf, remember, type Jar } from '../testing/through-root.js';
import { APP_APIS, type AppHttp } from './app-apis.js';
import { AppSignIn } from './AppSignIn.js';
import { IMMICH_ADMIN_EMAIL } from './immich-api.js';

const INSTANCE = 'inst-photos';
const OWNER = { id: 'owner-photos', email: 'owner@example.com', emailVerified: true, twoFactorEnabled: false, createdAt: '2026-12-20T00:00:00.000Z' };
const SHARED = { ...OWNER, id: 'shared-photos', email: 'pat@example.com' };
const STRANGER = { ...OWNER, id: 'stranger-photos', email: 'sam@example.com' };
const DEPLOYMENT = 'dep-photos';
const SIGN_IN = BUILT_IN_APP_SIGN_IN.immich as Extract<(typeof BUILT_IN_APP_SIGN_IN)[string], { method: 'oidc' }>;

const ctx: ContainerContext = { commands: localCommands(process.env) };
const quiet = { line: () => undefined };
let signingIn = OWNER.id;
let root: RootOnLoopback | undefined;
const containers: ContainerProvider[] = [];
let photosAt = '';
let mlAt = '';
let rootDb!: ReturnType<typeof memoryDatabase>;
let appSignIn!: AppSignIn;

const atPhotos: AppHttp = (path, init) => fetch(`${photosAt}${path}`, init);
const reachPhotos = { exec: async () => { throw new Error('Immich is reached through its API, never a command'); }, at: async () => atPhotos };

async function setUp(): Promise<void> {
  const ensured = await appSignIn.ensure(DEPLOYMENT);
  if (!ensured || 'waiting' in ensured) throw new Error(`the exposed Immich got no sign-in: ${JSON.stringify(ensured)}`);
  await appSignIn.applyAfterReady(DEPLOYMENT, ensured.bundle, reachPhotos);
}

const shareKey = (personId: string) => ({ instanceId: INSTANCE, to: { kind: 'app' as const, id: DEPLOYMENT }, personId });

async function share(personId: string, email: string, as: string): Promise<void> {
  const code = `h-${personId}-${randomUUID()}`;
  await rootDb.accounts.saveInvite({ id: `i-${code}`, codeHash: code, createdBy: OWNER.id, createdAt: '2026-12-20T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', email, app: { instanceId: INSTANCE, app: DEPLOYMENT, name: 'photos', as } });
  if (!(await rootDb.accounts.joinByInvite(code, personId, '2026-12-20T01:00:00.000Z'))) throw new Error(`${personId} could not join the shared Immich`);
}

async function logoutsTaken(narrowing: Promise<void>): Promise<void> {
  await narrowing;
  await root!.rp.deliverLogouts();
  expect(await root!.rp.appLogoutsWaiting(INSTANCE)).toEqual([]);
}

async function narrowedTo(personId: string, as: string): Promise<void> {
  const lowered = await rootDb.accounts.setShareRole(shareKey(personId), { as });
  if (!lowered) throw new Error(`${personId} holds no share of the Immich to lower`);
  await logoutsTaken(root!.rp.narrowed(lowered, new Date().toISOString()));
}

async function removedFromShare(personId: string): Promise<void> {
  const removed: Share | undefined = await rootDb.accounts.removeShare(shareKey(personId));
  if (!removed) throw new Error(`${personId} holds no share of the Immich to remove`);
  await logoutsTaken(root!.rp.removedFrom(removed, new Date().toISOString()));
}

interface Landed { accessToken: string }

async function signInToPhotos(who: string): Promise<Landed | { refused: string }> {
  signingIn = who;
  const photosJar: Jar = new Map();
  const rootJar: Jar = new Map();
  const started = await fetch(`${photosAt}/api/oauth/authorize`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirectUri: `${photosAt}/auth/login` }) });
  if (!started.ok) throw new Error(`Immich would not start a sign-in through root: ${started.status} ${await started.text()}`);
  remember(photosJar, started);
  const follow = async (at: string): Promise<string> => {
    if (at.startsWith(photosAt)) return at;
    const res = await fetch(at, { redirect: 'manual', headers: rootJar.size ? { cookie: cookieOf(rootJar) } : {} });
    remember(rootJar, res);
    const location = res.headers.get('location');
    if (!location || ![302, 303].includes(res.status)) throw new Error(`${at} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return follow(new URL(location, at).toString());
  };
  const back = await follow(((await started.json()) as { url: string }).url);
  if (new URL(back).searchParams.has('error')) return { refused: back };
  const finished = await fetch(`${photosAt}/api/oauth/callback`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: cookieOf(photosJar) }, body: JSON.stringify({ url: back }) });
  if (!finished.ok) return { refused: `${finished.status} ${await finished.text()}` };
  return { accessToken: ((await finished.json()) as { accessToken: string }).accessToken };
}

interface PhotosPerson { id: string; email: string; isAdmin: boolean; oauthId: string; status: string; deletedAt: string | null }

const me = async (landed: Landed): Promise<PhotosPerson | number> => {
  const res = await fetch(`${photosAt}/api/users/me`, { headers: { authorization: `Bearer ${landed.accessToken}` } });
  return res.ok ? (await res.json()) as PhotosPerson : res.status;
};

async function held(field: 'appAdminPassword' | 'appApiKey'): Promise<string> {
  const value = (await rootDb.infrastructure.getDeployments()).find((one) => one.id === DEPLOYMENT)?.[field];
  if (typeof value !== 'string' || !value) throw new Error(`Koala keeps no ${field} for Immich`);
  return value;
}

async function accounts(): Promise<PhotosPerson[]> {
  const res = await fetch(`${photosAt}/api/admin/users?withDeleted=true`, { headers: { 'x-api-key': await held('appApiKey') } });
  if (!res.ok) throw new Error(`Immich would not list its people to Koala: ${res.status} ${await res.text()}`);
  return (await res.json()) as PhotosPerson[];
}

const landedAs = async (who: string): Promise<{ landed: Landed; person: PhotosPerson }> => {
  const landed = await signInToPhotos(who);
  if (!('accessToken' in landed)) throw new Error(`${who} could not sign in to Immich: ${landed.refused}`);
  const person = await me(landed);
  if (typeof person === 'number') throw new Error(`Immich did not know ${who} right after they signed in: ${person}`);
  return { landed, person };
};

function inContainer(name: string, image: string, run: readonly string[], command: readonly string[] = []): ContainerProvider {
  const container = containerProvider({ name: `koala-photos-${name}-${randomUUID().slice(0, 8)}`, image, run: [...throwawayLabel(), '--network', 'host', ...run], command, publish: [] });
  containers.push(container);
  return container;
}

const envArgs = (env: Readonly<Record<string, string>>): string[] => Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`]);

beforeAll(async () => {
  const [photosPort, dbPort, cachePort, mlPort] = [await portToHandOn(), await portToHandOn(), await portToHandOn(), await portToHandOn()];
  photosAt = `http://photos.localhost:${photosPort}`;
  mlAt = `http://127.0.0.1:${mlPort}`;
  rootDb = memoryDatabase();
  for (const person of [OWNER, SHARED, STRANGER]) await rootDb.accounts.saveUser(person);

  root = await rootOnLoopback(rootDb, 'immich-dependency-proof-cookie-key-at-least-32', () => signingIn);
  const { rp, rootUrl, issuer, dataKey } = root;

  const dep: DeploymentMetadata = {
    id: DEPLOYMENT, name: 'photos', clusterId: 'c1', ownerId: OWNER.id, strategy: 'native', appType: 'immich', status: 'running',
    isExposedLocally: true, localExposureUrl: photosAt,
  };
  await rootDb.infrastructure.saveDeployment(dep);
  const redirectsOf = (hosts: readonly string[]) => hosts.flatMap((host) => SIGN_IN.oidc.redirectPaths.map((path) => `${host.replace(/\/+$/, '')}${path}`));
  appSignIn = new AppSignIn({
    db: rootDb,
    rootUrl,
    dataKey,
    apis: APP_APIS,
    clients: {
      create: async (input) => {
        if (input.kind !== 'app-sso') throw new Error('Immich signs people in, so its client is an app-sso one');
        const redirectUris = redirectsOf(input.hosts);
        const created = await rp.createAppClient({ instanceId: INSTANCE, ownerId: OWNER.id, deploymentId: input.deploymentId, kind: 'app-sso', name: input.name, appType: input.appType, authMethod: 'client_secret_basic', redirectUris, backchannelLogoutUri: backchannelLogoutUriOf(redirectUris, input.backChannelPath) });
        return { ...created, issuer, tokenEndpoint: `${issuer}/token` };
      },
      updateHosts: async (clientId, hosts, about) => {
        const redirectUris = redirectsOf(hosts);
        const updated = await rp.updateAppSignInClient(INSTANCE, clientId, { redirectUris, projectId: about.projectId, backchannelLogoutUri: backchannelLogoutUriOf(redirectUris, about.backChannelPath) });
        if (!updated) throw new Error('the Immich client is gone');
        return updated;
      },
      revokeForDeployment: async (deploymentId) => { await rp.revokeDeploymentAppClients(INSTANCE, deploymentId); },
    },
  });

  const database = inContainer('db', IMMICH_DATABASE_IMAGE, envArgs(immichDatabaseEnv), immichDatabaseCommand(dbPort));
  const cache = inContainer('cache', IMMICH_CACHE_IMAGE, [], immichCacheCommand(cachePort));
  const ml = inContainer('ml', IMMICH_ML_IMAGES.cpu, envArgs(immichMlEnv(mlPort)));
  const server = inContainer('server', IMMICH_SERVER_IMAGE, envArgs({ ...immichServerEnv(dbPort, cachePort, mlPort), IMMICH_PORT: String(photosPort), IMMICH_HOST: '127.0.0.1' }));
  const stopped = (among: readonly ContainerProvider[]) => async (): Promise<string | undefined> => {
    for (const container of among) {
      const ended = await container.ended(ctx, quiet);
      if (ended) return ended;
    }
    return undefined;
  };
  const listening = (port: number) => new Promise<boolean>((done) => {
    const socket = connect({ host: '127.0.0.1', port }, () => { socket.end(); done(true); });
    socket.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'ECONNREFUSED') throw err;
      done(false);
    });
  });
  await database.start(ctx, quiet);
  await cache.start(ctx, quiet);
  await ml.start(ctx, quiet);
  await untilFound('Immich\'s database, cache and machine learning listening', async () => (await listening(dbPort)) && (await listening(cachePort)) && (await listening(mlPort)) ? true : waiting('its database, cache or machine learning is not listening yet'), stopped([database, cache, ml]));
  await server.start(ctx, quiet);
  await untilFound('Immich answering', async () => {
    const answered = await fetch(`${photosAt}/api/server/ping`).catch((err: Error & { cause?: { code?: string } }) => {
      if (err.cause?.code === 'ECONNREFUSED') return undefined;
      throw err;
    });
    if (!answered) return waiting('Immich is not listening yet');
    return answered.ok ? true : waiting(`its ping answered ${answered.status}`);
  }, stopped(containers));
  await setUp();
});

afterAll(async () => {
  for (const container of containers.reverse()) if (container.remove) await container.remove(ctx, quiet);
  if (root) await root.close();
});

describe('the pinned Immich, signed in to through a real root by its own OpenID Connect, as Koala sets it up through its API', () => {
  it('takes root as its only way in once Koala set it up, its own password sign-in turned off, and is the same after the set-up runs again', async () => {
    await setUp();
    const features = (await (await fetch(`${photosAt}/api/server/features`)).json()) as { oauth: boolean; oauthAutoLaunch: boolean; passwordLogin: boolean };
    expect(features).toMatchObject({ oauth: true, oauthAutoLaunch: true, passwordLogin: false });
    const local = await fetch(`${photosAt}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: IMMICH_ADMIN_EMAIL, password: await held('appAdminPassword') }) });
    expect(local.status).toBe(401);
  });

  it('lands the owner in it as themselves, an admin, the first time they sign in through root', async () => {
    const { person } = await landedAs(OWNER.id);
    expect(person).toMatchObject({ email: OWNER.email, isAdmin: true, oauthId: OWNER.id });
  });

  it('lands someone it is shared with as an ordinary user, the role their share names, and finds the same account the next time', async () => {
    await share(SHARED.id, SHARED.email, 'user');
    const first = await landedAs(SHARED.id);
    expect(first.person).toMatchObject({ email: SHARED.email, isAdmin: false, oauthId: SHARED.id });
    expect((await landedAs(SHARED.id)).person.id).toBe(first.person.id);
  });

  it('refuses a stranger: root does not sign them in to it, and it makes them no account', async () => {
    expect(await signInToPhotos(STRANGER.id)).toEqual({ refused: expect.stringContaining('error=') as unknown });
    expect((await accounts()).map((one) => one.email)).not.toContain(STRANGER.email);
  });

  it('ends someone\'s open session at once by root\'s back-channel logout when their role on it is lowered, and lets them back in with the lower role', async () => {
    expect(await rootDb.accounts.setShareRole(shareKey(SHARED.id), { as: 'admin' })).toBeDefined();
    const admin = await landedAs(SHARED.id);
    expect(admin.person.isAdmin).toBe(true);

    await narrowedTo(SHARED.id, 'user');
    expect(await me(admin.landed)).toBe(401);
    const back = await landedAs(SHARED.id);
    expect(back.person).toMatchObject({ id: admin.person.id, isAdmin: false });
  });

  it('ends a removed person\'s open session at once and keeps their account, data and all; shared again, they find the same account', async () => {
    const open = await landedAs(SHARED.id);
    await removedFromShare(SHARED.id);
    await appSignIn.revoked({ personId: SHARED.id, because: 'removed-from-app', appId: DEPLOYMENT, at: new Date().toISOString() }, reachPhotos);

    expect(await me(open.landed)).toBe(401);
    expect(await signInToPhotos(SHARED.id)).toEqual({ refused: expect.stringContaining('error=') as unknown });
    expect((await accounts()).find((one) => one.oauthId === SHARED.id)).toMatchObject({ id: open.person.id, status: 'active', deletedAt: null });

    await share(SHARED.id, SHARED.email, 'user');
    expect((await landedAs(SHARED.id)).person).toMatchObject({ id: open.person.id, isAdmin: false });
  });

  it('ends the owner\'s session there when they sign out everywhere, and lets them back in as its admin', async () => {
    const open = await landedAs(OWNER.id);
    await logoutsTaken(root!.rp.revoke({ personId: OWNER.id, because: 'signed-out-everywhere', at: new Date().toISOString() }));
    expect(await me(open.landed)).toBe(401);
    expect((await landedAs(OWNER.id)).person).toMatchObject({ id: open.person.id, isAdmin: true });
  });

  it('runs its machine learning beside it, answering on loopback, and its server turns to it for machine learning', async () => {
    const ping = await fetch(`${mlAt}/ping`);
    expect([ping.status, await ping.text()]).toEqual([200, 'pong']);
    const config = await fetch(`${photosAt}/api/system-config`, { headers: { 'x-api-key': await held('appApiKey') } });
    expect(config.status).toBe(200);
    expect(((await config.json()) as { machineLearning: { enabled: boolean; urls: string[] } }).machineLearning).toMatchObject({ enabled: true, urls: [mlAt] });
  });

  it('answers a smart search, which its machine learning reads the words of', async () => {
    const { landed } = await landedAs(OWNER.id);
    const searched = await fetch(`${photosAt}/api/search/smart`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${landed.accessToken}` }, body: JSON.stringify({ query: 'a dog on a beach' }) });
    const body = await searched.text();
    expect(searched.status, body).toBe(200);
    expect((JSON.parse(body) as { assets: { items: unknown[] } }).assets.items).toEqual([]);
  });

  it('deletes someone\'s account there once their account is removed for good, and ends their session', async () => {
    const open = await landedAs(SHARED.id);
    const at = new Date().toISOString();
    await logoutsTaken(root!.rp.revoke({ personId: SHARED.id, because: 'account-removed', at }));
    await appSignIn.revoked({ personId: SHARED.id, because: 'account-removed', at }, reachPhotos);
    expect(await me(open.landed)).toBe(401);
    const theirs = (await accounts()).find((one) => one.oauthId === SHARED.id);
    expect(theirs?.deletedAt ?? 'gone').not.toBeNull();
    expect(theirs?.status ?? 'gone').not.toBe('active');
  });
});
