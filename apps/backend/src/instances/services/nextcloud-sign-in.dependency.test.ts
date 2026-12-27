import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localCommands, untilFound, waiting } from '@koala/provision';
import { containersOn, throwawayLabel } from '@koala/provision/testing';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { NEXTCLOUD_DATABASE, NEXTCLOUD_DATABASE_IMAGE, NEXTCLOUD_IMAGE, NEXTCLOUD_PORT, nextcloudEnv } from 'cdktf-infra/nextcloud-images';
import { BUILT_IN_APP_SIGN_IN, type SignInBundle } from '../../infrastructure/index.js';
import { appBehindRoot, type AppRootedOnLoopback, type PodCommands } from '../testing/app-through-root.js';
import { cookieOf, remember, walkedThroughRoot, type Jar } from '../testing/through-root.js';

const INSTANCE = 'inst-cloud';
const OWNER = { id: 'owner-cloud', email: 'owner@example.com', emailVerified: true, twoFactorEnabled: false, createdAt: '2026-12-20T00:00:00.000Z' };
const SHARED = { ...OWNER, id: 'shared-cloud', email: 'pat@example.com' };
const STRANGER = { ...OWNER, id: 'stranger-cloud', email: 'sam@example.com' };
const NEVER_CAME = { ...OWNER, id: 'never-came-cloud', email: 'kim@example.com' };
const DEPLOYMENT = 'dep-cloud';
const INSIDE = 'cloud-1a2b3c.apps.local';
const PUBLIC = 'https://cloud-bo.koala.example';
const NESTED = 'https://cloud.bo.koala.example';
const SIGN_IN = BUILT_IN_APP_SIGN_IN.nextcloud as Extract<(typeof BUILT_IN_APP_SIGN_IN)[string], { method: 'oidc' }>;

const containers = containersOn(localCommands(process.env));
const run = randomUUID().slice(0, 8);
const network = `koala-cloud-${run}`;
const database = `koala-cloud-${run}-db`;
const cloud = `koala-cloud-${run}-app`;
let signingIn = OWNER.id;
let cloudAt = '';
let alsoAt = '';
let behindRoot: AppRootedOnLoopback | undefined;
const app = (): AppRootedOnLoopback => {
  if (!behindRoot) throw new Error('the Nextcloud behind root was not started');
  return behindRoot;
};

const OCC = ['runuser', '-u', 'www-data', '--', 'php', '/var/www/html/occ'];
const occ = (...args: string[]): Promise<string> => containers.exec(cloud, [...OCC, ...args]);

function inThePod(bundle: SignInBundle): PodCommands {
  const env = Object.fromEntries(bundle.env.map((entry) => {
    const value = entry.secretKey ? bundle.secretData[entry.secretKey] : entry.value;
    if (value === undefined) throw new Error(`the sign-in bundle gives ${entry.name} no value`);
    return [entry.name, value];
  }));
  return async (container, command) => {
    if (container !== 'nextcloud') throw new Error(`Koala ran a command in the ${container} container, which the Nextcloud pod does not have`);
    await containers.exec(cloud, command, { env });
  };
}

const NAVIGATING = { accept: 'text/html', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };

async function signInToCloud(who: string, through = cloudAt): Promise<{ jar: Jar } | { refused: string }> {
  signingIn = who;
  const { appJar: cloudJar, at: back } = await walkedThroughRoot(through, `${through}/index.php/login`,
    (at, next) => at.startsWith(app().root.rootUrl) && !next.startsWith(app().root.rootUrl), NAVIGATING);
  if (new URL(back).searchParams.has('error')) return { refused: back };
  if (!back.startsWith(through)) return { refused: `root sent them back to ${back}, not to ${through} where they opened it` };
  const landed = await fetch(back, { redirect: 'manual', headers: { ...NAVIGATING, cookie: cookieOf(cloudJar) } });
  remember(cloudJar, landed);
  if (landed.status !== 303 && landed.status !== 302) return { refused: `${landed.status} ${(await landed.text()).slice(0, 300)}` };
  return { jar: cloudJar };
}

async function openedAt(host: string): Promise<{ status: number; sentBackTo?: string | undefined }> {
  const jar: Jar = new Map();
  const { hostname, port } = new URL(cloudAt);
  const step = async (path: string): Promise<{ status: number; sentBackTo?: string | undefined }> => {
    const answer = await new Promise<http.IncomingMessage>((done, failed) => {
      http.get({ hostname, port, path, headers: { ...NAVIGATING, host, cookie: cookieOf(jar) } }, done).on('error', failed);
    });
    answer.resume();
    remember(jar, new Response(null, { headers: (answer.headers['set-cookie'] ?? []).map((line): [string, string] => ['set-cookie', line]) }));
    const status = answer.statusCode ?? 0;
    if (!answer.headers.location) return { status };
    const next = new URL(answer.headers.location, cloudAt);
    if (next.origin === app().root.rootUrl) return { status, sentBackTo: next.searchParams.get('redirect_uri') ?? 'nowhere' };
    return step(`${next.pathname}${next.search}`);
  };
  return step('/index.php/login');
}

interface CloudPerson { id: string; email: string | null; groups: string[] }

async function me(by: { jar: Jar } | { appPassword: { user: string; password: string } }, through = cloudAt): Promise<CloudPerson | number> {
  const auth = 'jar' in by
    ? { cookie: cookieOf(by.jar) }
    : { authorization: `Basic ${Buffer.from(`${by.appPassword.user}:${by.appPassword.password}`).toString('base64')}` };
  const res = await fetch(`${through}/ocs/v2.php/cloud/user?format=json`, { headers: { 'ocs-apirequest': 'true', accept: 'application/json', ...auth } });
  if (!res.ok) return res.status;
  return ((await res.json()) as { ocs: { data: CloudPerson } }).ocs.data;
}

async function landedAs(who: string, through = cloudAt): Promise<{ jar: Jar; person: CloudPerson }> {
  const landed = await signInToCloud(who, through);
  if (!('jar' in landed)) throw new Error(`${who} could not sign in to Nextcloud: ${landed.refused}`);
  const person = await me(landed, through);
  if (typeof person === 'number') throw new Error(`Nextcloud did not know ${who} right after they signed in: ${person}`);
  return { jar: landed.jar, person };
}

async function appPasswordOf(user: string): Promise<{ user: string; password: string }> {
  const said = await occ('user:auth-tokens:add', '--no-interaction', '--name=desktop', user);
  const password = /\b([A-Za-z0-9]{72})\b/.exec(said)?.[1];
  if (!password) throw new Error(`occ made no app password for ${user}: ${said}`);
  const held = { user, password };
  expect(await me({ appPassword: held })).toMatchObject({ id: user });
  return held;
}

async function tokensOf(user: string): Promise<string[]> {
  return (JSON.parse(await occ('user:auth-tokens:list', '--output=json', user)) as Array<{ name: string }>).map((token) => token.name);
}

async function appPasswordRefused(held: { user: string; password: string }): Promise<void> {
  expect(await tokensOf(held.user)).toEqual([]);
  await untilFound(`Nextcloud refusing ${held.user}'s app password once the token its web server cached lapses`, async () => {
    const answer = await me({ appPassword: held });
    return answer === 401 ? true : waiting('Nextcloud still answers from the token its web server cached before Koala deleted it');
  }, async () => ((await tokensOf(held.user)).length > 0 ? `Nextcloud holds tokens of ${held.user} again` : ended(cloud)));
}

async function account(user: string): Promise<{ enabled: boolean; groups: string[] } | 'none'> {
  const said = await containers.exec(cloud, ['sh', '-c', `${OCC.join(' ')} user:info --output=json "$0" || true`, user]);
  if (said.includes('user not found')) return 'none';
  return JSON.parse(said) as { enabled: boolean; groups: string[] };
}

const fileThere = async (user: string, name: string): Promise<boolean> =>
  (await containers.exec(cloud, ['sh', '-c', 'test -f "/var/www/html/data/$0/files/$1" && echo there || echo gone', user, name])) === 'there';

async function keepFile(held: { user: string; password: string }, name: string): Promise<void> {
  const res = await fetch(`${cloudAt}/remote.php/dav/files/${encodeURIComponent(held.user)}/${name}`, {
    method: 'PUT',
    headers: { authorization: `Basic ${Buffer.from(`${held.user}:${held.password}`).toString('base64')}` },
    body: 'kept until removed for good',
  });
  if (!res.ok) throw new Error(`Nextcloud would not keep ${name} for ${held.user}: ${res.status} ${await res.text()}`);
}

const ended = async (name: string): Promise<string | undefined> => {
  const status = await containers.status(name);
  if (status === undefined) return `the container ${name} is gone`;
  return status.state === 'running' ? undefined : `${name} is ${status.state} (exit code ${status.code}): ${await containers.logs(name, 30)}`;
};

beforeAll(async () => {
  const gateway = await containers.makeNetwork(network);
  const dbPassword = randomBytes(18).toString('hex');
  await containers.run(database, [...throwawayLabel(), '--network', network,
    '-e', `MYSQL_DATABASE=${NEXTCLOUD_DATABASE}`, '-e', `MYSQL_USER=${NEXTCLOUD_DATABASE}`, '-e', `MYSQL_PASSWORD=${dbPassword}`, '-e', `MYSQL_ROOT_PASSWORD=${randomBytes(18).toString('hex')}`,
    NEXTCLOUD_DATABASE_IMAGE]);
  const env = { ...nextcloudEnv(database, ['nextcloud', 'localhost', INSIDE]), MYSQL_PASSWORD: dbPassword, NEXTCLOUD_ADMIN_PASSWORD: randomBytes(18).toString('hex') };
  const alsoPort = await portToHandOn();
  await containers.run(cloud, [...throwawayLabel(), '--network', network, '-p', `127.0.0.1:${alsoPort}:${NEXTCLOUD_PORT}`, ...Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`]), NEXTCLOUD_IMAGE]);
  cloudAt = `http://${await containers.addressOn(cloud, network)}`;
  alsoAt = `http://127.0.0.1:${alsoPort}`;
  await untilFound('Nextcloud installed and serving', async () => {
    const said = await containers.logs(cloud, 400);
    return said.includes('resuming normal operations') ? true : waiting(`its last line: ${said.split('\n').at(-1) ?? 'none'}`);
  }, async () => (await ended(database)) ?? ended(cloud));

  behindRoot = await appBehindRoot({
    instanceId: INSTANCE, ownerId: OWNER.id, app: 'Nextcloud', redirectPaths: SIGN_IN.oidc.redirectPaths, tokenAuth: SIGN_IN.oidc.tokenAuth,
    cookieKey: 'nextcloud-dependency-proof-cookie-key-at-least-32', people: [OWNER, SHARED, STRANGER, NEVER_CAME], signingIn: () => signingIn,
    rootHost: gateway, inPod: inThePod,
    deployment: { id: DEPLOYMENT, name: 'cloud', clusterId: 'c1', ownerId: OWNER.id, strategy: 'native', appType: 'nextcloud', status: 'running', isExposedLocally: true, localExposureUrl: cloudAt, previewLocalUrl: alsoAt },
  });
  await app().setUp();
});

afterAll(async () => {
  await containers.remove(cloud);
  await containers.remove(database);
  await containers.removeNetwork(network);
  if (behindRoot) await behindRoot.root.close();
});

describe('the pinned Nextcloud, signed in to through a real root by its pinned user_oidc app, as Koala sets it up with occ', () => {
  it('sends a person who opens it straight to root, and is the same after the set-up runs again', async () => {
    await app().setUp();
    const jar: Jar = new Map();
    const opened = await fetch(`${cloudAt}/index.php/login`, { redirect: 'manual', headers: NAVIGATING });
    remember(jar, opened);
    expect(opened.status).toBe(302);
    const atUserOidc = await fetch(new URL(opened.headers.get('location')!, cloudAt), { redirect: 'manual', headers: { ...NAVIGATING, cookie: cookieOf(jar) } });
    expect(atUserOidc.headers.get('location')).toMatch(new RegExp(`^${app().root.issuer}/auth\\?`));
  });

  it('trusts every address it is signed in to at, and keeps someone who opened it at another of them there through root and back', async () => {
    const { person } = await landedAs(OWNER.id, alsoAt);
    expect(person).toMatchObject({ id: OWNER.id, email: OWNER.email });
  });

  it('lands the owner in it as themselves, an admin, the first time they sign in through root', async () => {
    const { person } = await landedAs(OWNER.id);
    expect(person).toMatchObject({ id: OWNER.id, email: OWNER.email });
    expect(person.groups).toContain('admin');
  });

  it('makes someone it is shared with as a user an account named by their id at root, outside its admin group, and signs them in to that same account again', async () => {
    await app().shared(SHARED.id, SHARED.email, 'user');
    const { person } = await landedAs(SHARED.id);
    expect(person).toMatchObject({ id: SHARED.id, email: SHARED.email });
    expect(person.groups).not.toContain('admin');
    expect(await account(SHARED.id)).toMatchObject({ enabled: true, groups: [] });
    expect((await landedAs(SHARED.id)).person.id).toBe(SHARED.id);
  });

  it('refuses a stranger: root does not sign them in to it, and it makes them no account', async () => {
    expect(await signInToCloud(STRANGER.id)).toEqual({ refused: expect.stringContaining('error=') as unknown });
    expect(await account(STRANGER.id)).toBe('none');
  });

  it('ends someone\'s open session at once by root\'s back-channel logout alone, and lets them back in', async () => {
    const open = await landedAs(OWNER.id);
    await app().revoked(OWNER.id, 'signed-out-everywhere');
    expect(await me(open)).toBe(401);
    const back = await landedAs(OWNER.id);
    expect(back.person.id).toBe(OWNER.id);
    expect(back.person.groups).toContain('admin');
  });

  it('takes a lowered role at once: their open session ends, their app passwords are deleted and refused once its web server\'s token cache lapses, and they come back without admin', async () => {
    await app().roleGiven(SHARED.id, 'admin');
    const admin = await landedAs(SHARED.id);
    expect(admin.person.groups).toContain('admin');
    const desktop = await appPasswordOf(SHARED.id);

    await app().lowered(SHARED.id, 'user');
    expect(await me(admin)).toBe(401);
    await appPasswordRefused(desktop);
    const back = await landedAs(SHARED.id);
    expect(back.person.id).toBe(admin.person.id);
    expect(back.person.groups).not.toContain('admin');
  });

  it('ends a removed person\'s session at once and deletes their app passwords, and keeps their account and files; shared again, they find them', async () => {
    const open = await landedAs(SHARED.id);
    const desktop = await appPasswordOf(SHARED.id);
    await keepFile(desktop, 'notes.txt');

    await app().removed(SHARED.id);
    expect(await me(open)).toBe(401);
    await appPasswordRefused(desktop);
    expect(await signInToCloud(SHARED.id)).toEqual({ refused: expect.stringContaining('error=') as unknown });
    expect(await account(SHARED.id)).toMatchObject({ enabled: true });
    expect(await fileThere(SHARED.id, 'notes.txt')).toBe(true);

    await app().shared(SHARED.id, SHARED.email, 'user');
    expect((await landedAs(SHARED.id)).person).toMatchObject({ id: SHARED.id });
    expect(await fileThere(SHARED.id, 'notes.txt')).toBe(true);
  });

  it('deletes someone\'s account and files there once their account is removed for good, and ends their session', async () => {
    const open = await landedAs(SHARED.id);
    await app().removedForGood(SHARED.id);
    expect(await me(open)).toBe(401);
    expect(await account(SHARED.id)).toBe('none');
    expect(await fileThere(SHARED.id, 'notes.txt')).toBe(false);
  });

  it('removes someone it was shared with who never signed in to it, and removes them for good, each done and safe to repeat, though it never made them an account', async () => {
    await app().shared(NEVER_CAME.id, NEVER_CAME.email, 'user');
    await app().lowered(NEVER_CAME.id, 'user');
    await app().removed(NEVER_CAME.id);
    await app().removedForGood(NEVER_CAME.id);
    await app().removedForGood(NEVER_CAME.id);
    expect(await account(NEVER_CAME.id)).toBe('none');
  });

  it('never deletes the owner\'s own account when the owner\'s account goes', async () => {
    await app().removedForGood(OWNER.id);
    expect(await account(OWNER.id)).toMatchObject({ enabled: true });
  });

  it('answers each of its addresses as itself, https on the internet and http on this computer, and one only Koala\'s cluster knows as its main one; an address it lost is trusted no more', async () => {
    const back = (origin: string) => ({ status: 303, sentBackTo: `${origin}/apps/user_oidc/code` });
    const hostOf = (origin: string) => new URL(origin).host;
    await app().readdressed({ isExposedPublicly: true, publicExposureUrl: PUBLIC, previewPublicUrl: NESTED });
    expect(await openedAt(hostOf(PUBLIC))).toEqual(back(PUBLIC));
    expect(await openedAt(hostOf(NESTED))).toEqual(back(NESTED));
    expect(await openedAt(hostOf(cloudAt))).toEqual(back(cloudAt));
    expect(await openedAt(INSIDE)).toEqual(back(PUBLIC));
    expect(await openedAt('someone-elses.example')).toEqual({ status: 400 });

    await app().readdressed({ previewPublicUrl: '' });
    expect(await openedAt(hostOf(NESTED))).toEqual({ status: 400 });
    expect(await openedAt(hostOf(PUBLIC))).toEqual(back(PUBLIC));

    await app().readdressed({ isExposedPublicly: false, publicExposureUrl: '' });
    expect(await openedAt(hostOf(PUBLIC))).toEqual({ status: 400 });
    expect(await openedAt(INSIDE)).toEqual(back(cloudAt));
    expect(await openedAt(hostOf(cloudAt))).toEqual(back(cloudAt));
  });
});
