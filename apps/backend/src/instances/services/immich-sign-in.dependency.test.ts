import { connect } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { untilFound, waiting } from '@koala/provision';
import {
  IMMICH_CACHE_IMAGE, IMMICH_DATABASE_IMAGE, IMMICH_ML_IMAGES, IMMICH_SERVER_IMAGE, immichCacheCommand, immichDatabaseCommand, immichDatabaseEnv, immichMlEnv, immichServerEnv,
} from 'cdktf-infra/immich-images';
import { BUILT_IN_APP_SIGN_IN } from '../../infrastructure/index.js';
import { appBehindRoot, appContainers, type AppRootedOnLoopback } from '../testing/app-through-root.js';
import { IMMICH_ADMIN_EMAIL } from './immich-api.js';
import { cookieOf, remember, type Jar } from '../testing/through-root.js';

const INSTANCE = 'inst-photos';
const OWNER = { id: 'owner-photos', email: 'owner@example.com', emailVerified: true, twoFactorEnabled: false, createdAt: '2026-12-20T00:00:00.000Z' };
const SHARED = { ...OWNER, id: 'shared-photos', email: 'pat@example.com' };
const STRANGER = { ...OWNER, id: 'stranger-photos', email: 'sam@example.com' };
const DEPLOYMENT = 'dep-photos';
const SIGN_IN = BUILT_IN_APP_SIGN_IN.immich as Extract<(typeof BUILT_IN_APP_SIGN_IN)[string], { method: 'oidc' }>;

let signingIn = OWNER.id;
const containers = appContainers('photos');
let photosAt = '';
let mlAt = '';
let photos: AppRootedOnLoopback | undefined;
const behind = (): AppRootedOnLoopback => {
  if (!photos) throw new Error('the Immich behind root was not started');
  return photos;
};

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
  const value = (await behind().db.infrastructure.getDeployments()).find((one) => one.id === DEPLOYMENT)?.[field];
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

const envArgs = (env: Readonly<Record<string, string>>): string[] => Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`]);

beforeAll(async () => {
  const [photosPort, dbPort, cachePort, mlPort] = [await portToHandOn(), await portToHandOn(), await portToHandOn(), await portToHandOn()];
  photosAt = `http://photos.localhost:${photosPort}`;
  mlAt = `http://127.0.0.1:${mlPort}`;
  photos = await appBehindRoot({
    instanceId: INSTANCE, ownerId: OWNER.id, app: 'Immich', redirectPaths: SIGN_IN.oidc.redirectPaths, tokenAuth: SIGN_IN.oidc.tokenAuth,
    cookieKey: 'immich-dependency-proof-cookie-key-at-least-32', people: [OWNER, SHARED, STRANGER], signingIn: () => signingIn,
    deployment: {
      id: DEPLOYMENT, name: 'photos', clusterId: 'c1', ownerId: OWNER.id, strategy: 'native', appType: 'immich', status: 'running',
      isExposedLocally: true, localExposureUrl: photosAt,
    },
  });

  const listening = (port: number) => new Promise<boolean>((done) => {
    const socket = connect({ host: '127.0.0.1', port }, () => { socket.end(); done(true); });
    socket.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'ECONNREFUSED') throw err;
      done(false);
    });
  });
  await containers.started('db', IMMICH_DATABASE_IMAGE, envArgs(immichDatabaseEnv), immichDatabaseCommand(dbPort));
  await containers.started('cache', IMMICH_CACHE_IMAGE, [], immichCacheCommand(cachePort));
  await containers.started('ml', IMMICH_ML_IMAGES.none, envArgs(immichMlEnv(mlPort, '127.0.0.1')));
  await untilFound('Immich\'s database, cache and machine learning listening', async () => (await listening(dbPort)) && (await listening(cachePort)) && (await listening(mlPort)) ? true : waiting('its database, cache or machine learning is not listening yet'), containers.ended);
  await containers.started('server', IMMICH_SERVER_IMAGE, envArgs({ ...immichServerEnv(dbPort, cachePort, mlAt), IMMICH_PORT: String(photosPort), IMMICH_HOST: '127.0.0.1' }));
  await containers.untilAnswering('Immich', `${photosAt}/api/server/ping`);
  await photos.setUp();
});

afterAll(async () => {
  await containers.removed();
  if (photos) await photos.root.close();
});

describe('the pinned Immich, signed in to through a real root by its own OpenID Connect, as Koala sets it up through its API', () => {
  it('takes root as its only way in once Koala set it up, its own password sign-in turned off, and is the same after the set-up runs again', async () => {
    await behind().setUp();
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
    await behind().shared(SHARED.id, SHARED.email, 'user');
    const first = await landedAs(SHARED.id);
    expect(first.person).toMatchObject({ email: SHARED.email, isAdmin: false, oauthId: SHARED.id });
    expect((await landedAs(SHARED.id)).person.id).toBe(first.person.id);
  });

  it('refuses a stranger: root does not sign them in to it, and it makes them no account', async () => {
    expect(await signInToPhotos(STRANGER.id)).toEqual({ refused: expect.stringContaining('error=') as unknown });
    expect((await accounts()).map((one) => one.email)).not.toContain(STRANGER.email);
  });

  it('ends someone\'s open session at once by root\'s back-channel logout when their role on it is lowered, and lets them back in with the lower role', async () => {
    await behind().roleGiven(SHARED.id, 'admin');
    const admin = await landedAs(SHARED.id);
    expect(admin.person.isAdmin).toBe(true);

    await behind().lowered(SHARED.id, 'user');
    expect(await me(admin.landed)).toBe(401);
    const back = await landedAs(SHARED.id);
    expect(back.person).toMatchObject({ id: admin.person.id, isAdmin: false });
  });

  it('ends a removed person\'s open session at once and keeps their account, data and all; shared again, they find the same account', async () => {
    const open = await landedAs(SHARED.id);
    await behind().removed(SHARED.id);

    expect(await me(open.landed)).toBe(401);
    expect(await signInToPhotos(SHARED.id)).toEqual({ refused: expect.stringContaining('error=') as unknown });
    expect((await accounts()).find((one) => one.oauthId === SHARED.id)).toMatchObject({ id: open.person.id, status: 'active', deletedAt: null });

    await behind().shared(SHARED.id, SHARED.email, 'user');
    expect((await landedAs(SHARED.id)).person).toMatchObject({ id: open.person.id, isAdmin: false });
  });

  it('ends the owner\'s session there when they sign out everywhere, and lets them back in as its admin', async () => {
    const open = await landedAs(OWNER.id);
    await behind().revoked(OWNER.id, 'signed-out-everywhere');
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
    await behind().removedForGood(SHARED.id);
    expect(await me(open.landed)).toBe(401);
    const theirs = (await accounts()).find((one) => one.oauthId === SHARED.id);
    expect(theirs?.deletedAt ?? 'gone').not.toBeNull();
    expect(theirs?.status ?? 'gone').not.toBe('active');
  });
});
