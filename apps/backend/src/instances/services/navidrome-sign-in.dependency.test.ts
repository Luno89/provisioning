import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from '@playwright/test';
import express from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { untilFound, waiting } from '@koala/provision';
import { BUILT_IN_APP_SIGN_IN } from '../../infrastructure/index.js';
import { decryptValue, generateKey, principalOf, type Claim, type UserMetadata } from '../../platform/index.js';
import { EDGE_TEST_IMAGE } from '../../platform/testing/edge-caddy.js';
import { edgeSite, localHost } from '../lib/edge-addresses.js';
import { EDGE_APP_CALLBACK_PATH } from '../lib/edge-auth.js';
import { edgeAuthRouter } from '../routes/edge-auth.js';
import { appBehindRoot, appContainers, type AppRootedOnLoopback } from '../testing/app-through-root.js';
import { signInOwnerSession } from '../testing/edge-people.js';
import { navidromeBehaviour } from '../testing/navidrome-behaviour.js';
import { handsOver } from '../wiring/sign-in.js';
import type { AppHttp } from './app-apis.js';
import { EdgeAuthService } from './EdgeAuthService.js';

const IMAGE = 'navidrome/navidrome:0.66.0@sha256:3df0fca81d2b81d3ccff31ab654dff091f87925aaf88ff1724fc4a6baed2e04f';
const INSTANCE = 'inst-music';
const DEPLOYMENT = 'dep-music';
const OWNER: UserMetadata = { id: 'owner-music', email: 'owner@example.com', emailVerified: true, twoFactorEnabled: false, createdAt: '2026-12-20T00:00:00.000Z' };
const PAT: UserMetadata = { ...OWNER, id: 'pat-music', email: 'pat@example.com' };
const CLAIMS = { role: 'instance' as const, instanceOwnerId: OWNER.id };
const SIGN_IN = BUILT_IN_APP_SIGN_IN.navidrome!;

const settings = (): string[] => {
  if (SIGN_IN.method !== 'account') throw new Error('Navidrome is not described as an app Koala makes accounts in');
  return SIGN_IN.delivery.flatMap((step) => (step.kind === 'env' ? Object.entries(step.map).flatMap(([name, given]) => ['-e', `${name}=${(given as { value: string }).value}`]) : []));
};

const navidromeOn = async (containers: ReturnType<typeof appContainers>, port: number): Promise<string> => {
  await containers.started('server', IMAGE, [...settings(), '-e', `ND_PORT=${port}`, '-e', 'ND_ADDRESS=127.0.0.1']);
  const at = `http://127.0.0.1:${port}`;
  await containers.untilAnswering('Navidrome', `${at}/ping`);
  return at;
};

describe('the pinned Navidrome, reached through its own API', () => {
  let running: ReturnType<typeof appContainers> | undefined;
  const gone = async (): Promise<void> => {
    await running?.removed();
    running = undefined;
  };
  afterEach(gone);
  navidromeBehaviour(async (): Promise<AppHttp> => {
    await gone();
    running = appContainers('music-api');
    const at = await navidromeOn(running, await portToHandOn());
    return (path, init) => fetch(`${at}${path}`, init);
  });
});

describe('opening the pinned Navidrome in a browser, through Koala\'s real edge', () => {
  const containers = appContainers('music');
  const signedInAs: { sid: string; user: UserMetadata; claims: readonly Claim[] } = { sid: '', user: OWNER, claims: [] };
  let music: AppRootedOnLoopback;
  let koala: http.Server;
  let browser: Browser;
  let musicAt = '';
  let navidromeAt = '';
  let sessions = 0;

  const toKoala = async (user: UserMetadata, claims: readonly Claim[]): Promise<void> => {
    sessions += 1;
    Object.assign(signedInAs, { sid: `sid-${sessions}`, user, claims });
    await signInOwnerSession(music.db, signedInAs.sid, user, { kind: 'person', id: user.id, claims });
  };
  const asPat = (as: string): readonly Claim[] => [{ role: 'person' }, { role: 'app', app: DEPLOYMENT, as }];
  const stored = (page: Page): Promise<Record<string, string>> => page.evaluate<Record<string, string>>('({ ...localStorage })');
  const landed = async (page: Page): Promise<Record<string, string>> => {
    await page.waitForURL((url) => url.pathname === '/app/' && url.hash.startsWith('#/album'));
    return stored(page);
  };
  const opened = async (): Promise<Page> => {
    const context = await browser.newContext();
    context.setDefaultTimeout(0);
    context.setDefaultNavigationTimeout(0);
    return context.newPage();
  };
  const phoneAnswers = async (session: Record<string, string>): Promise<string> => {
    const asked = new URLSearchParams({ v: '1.16.1', c: 'phone', f: 'json', u: session.username!, t: session['subsonic-token']!, s: session['subsonic-salt']! });
    return ((await (await fetch(`${navidromeAt}/rest/ping.view?${asked}`)).json()) as { 'subsonic-response': { status: string } })['subsonic-response'].status;
  };

  beforeAll(async () => {
    const [navidromePort, edgePort] = [await portToHandOn(), await portToHandOn()];
    musicAt = `http://${localHost('music', edgePort)}`;
    navidromeAt = await navidromeOn(containers, navidromePort);
    music = await appBehindRoot({
      instanceId: INSTANCE, ownerId: OWNER.id, app: 'Navidrome', redirectPaths: [EDGE_APP_CALLBACK_PATH], tokenAuth: 'client_secret_basic',
      cookieKey: 'navidrome-sign-in-test-cookie-key-32-chars', people: [OWNER, PAT], signingIn: () => signedInAs.user.id, reachedAt: navidromeAt,
      deployment: { id: DEPLOYMENT, name: 'Music', appType: 'navidrome', clusterId: 'c1', ownerId: OWNER.id, strategy: 'native', status: 'running', isExposedLocally: true, localExposureUrl: musicAt, publicAccess: 'private' },
    });
    await music.setUp();

    const app = express();
    koala = http.createServer(app);
    await new Promise<void>((done) => koala.listen(0, '127.0.0.1', done));
    const koalaPort = (koala.address() as AddressInfo).port;
    const edgeAuth = new EdgeAuthService({
      db: music.db, sessionSecret: generateKey(), dataKey: generateKey(), publicUrl: `http://localhost:${koalaPort}`, claims: CLAIMS,
      handOver: handsOver(music.appSignIn, music.reach),
    });
    app.use('/api/edge', edgeAuthRouter({
      edgeAuth,
      sessions: { handle: (_req, _res, next) => next() },
      auth: { sessionOf: async () => ({ user: signedInAs.user, principal: { kind: 'person', id: signedInAs.user.id, claims: signedInAs.claims }, sessionId: signedInAs.sid, sessionAt: Date.now() }) },
    }));

    const folder = mkdtempSync(join(tmpdir(), 'koala-navidrome-edge-'));
    chmodSync(folder, 0o755);
    writeFileSync(join(folder, 'Caddyfile'), `{\n\tadmin off\n\tauto_https off\n}\n${edgeSite([localHost('music', edgePort)], `127.0.0.1:${navidromePort}`, 'http', { auth: 'private', authBackend: `127.0.0.1:${koalaPort}` })}`);
    await containers.started('edge', EDGE_TEST_IMAGE, ['-v', `${join(folder, 'Caddyfile')}:/etc/caddy/Caddyfile:ro`], ['caddy', 'run', '--config', '/etc/caddy/Caddyfile']);
    await untilFound('the edge sending people to Koala', async () => {
      const sent = await fetch(`${musicAt}/.koala/auth/start`, { redirect: 'manual' }).catch((err: Error & { cause?: { code?: string } }) => {
        if (err.cause?.code === 'ECONNREFUSED') return undefined;
        throw err;
      });
      return sent?.status === 302 ? true : waiting(`it answered ${sent?.status ?? 'nothing yet'}`);
    }, containers.ended);
    browser = await chromium.launch();
  });

  afterAll(async () => {
    await browser?.close();
    await containers.removed();
    koala?.closeAllConnections();
    await new Promise<void>((done) => (koala ? koala.close(() => done()) : done()));
    await music?.root.close();
  });

  it('lands the owner in it signed in as its administrator, with no login of its own shown and no password in the browser', async () => {
    await toKoala(OWNER, principalOf(OWNER, CLAIMS).claims);
    const page = await opened();
    await page.goto(`${musicAt}/app/`);
    expect(await landed(page)).toMatchObject({ username: OWNER.email, role: 'admin', 'is-authenticated': 'true' });
    expect(await page.locator('input[name=password]').count()).toBe(0);
    const [row] = await music.db.instances.getAppAccounts();
    const kept = await stored(page);
    expect(JSON.stringify(kept)).not.toContain(decryptValue(row!.password!, music.root.dataKey));

    const other = await opened();
    await other.goto(`${musicAt}/app/`);
    expect((await landed(other)).userId).toBe(kept.userId);
    await page.reload();
    expect(await landed(page)).toMatchObject({ userId: kept.userId });
  });

  it('takes someone whose session in it lapsed back to where the app starts, by the link on its own login', async () => {
    const page = await opened();
    await page.goto(`${musicAt}/app/`);
    await landed(page);
    await page.evaluate('localStorage.clear()');
    await page.reload();
    await page.getByRole('link', { name: 'Sign in with Koala' }).click();
    expect(await landed(page)).toMatchObject({ username: OWNER.email });
  });

  it('takes someone it is shared with from a role to another and out of it, each time ending what they had open there', async () => {
    await music.shared(PAT.id, PAT.email, 'admin');
    await toKoala(PAT, asPat('admin'));
    const page = await opened();
    await page.goto(`${musicAt}/app/`);
    const raised = await landed(page);
    expect(raised).toMatchObject({ username: PAT.email, role: 'admin' });
    expect(await phoneAnswers(raised)).toBe('ok');

    await music.lowered(PAT.id, 'user');
    expect(await phoneAnswers(raised)).toBe('failed');
    await music.db.platform.endBrowserSessions({ sub: PAT.id });
    await toKoala(PAT, asPat('user'));
    await page.goto(`${musicAt}/app/?again`);
    const lowered = await landed(page);
    expect(lowered).toMatchObject({ userId: raised.userId, username: PAT.email, role: 'regular' });

    await music.removed(PAT.id);
    expect(await phoneAnswers(lowered)).toBe('failed');
    await music.db.platform.endBrowserSessions({ sub: PAT.id });
    await toKoala(PAT, [{ role: 'person' }]);
    const refused = await page.goto(`${musicAt}/app/`);
    expect([refused?.status(), new URL(refused!.url()).pathname]).toEqual([404, '/api/edge/start']);
  });

  it('keeps no account in it for someone removed for good', async () => {
    await music.removedForGood(PAT.id);
    const { appAdminPassword } = (await music.db.infrastructure.getDeployments()).find((one) => one.id === DEPLOYMENT)!;
    const signedIn = (await (await fetch(`${navidromeAt}/auth/login`, { method: 'POST', body: JSON.stringify({ username: 'koala', password: appAdminPassword }) })).json()) as { token: string };
    const people = (await (await fetch(`${navidromeAt}/api/user`, { headers: { 'x-nd-authorization': `Bearer ${signedIn.token}` } })).json()) as { userName: string }[];
    expect(people.map((one) => one.userName).sort()).toEqual(['koala', OWNER.email]);
  });
});
