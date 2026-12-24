import { afterEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import { emptiedEachTime } from '../../platform/lib/test-database.js';
import { InstanceReach } from './InstanceReach.js';
import { instancesRouter } from '../routes/instances.js';
import { rootTokenOf } from '../wiring/sign-in.js';
import { InstanceWatchSetting } from './InstanceWatchSetting.js';
import { InstanceUpdates } from './InstanceUpdates.js';
import { appSignInThroughRoot, cookieOf, machinesThroughRoot, remember, rootSignInWorld, runBearersThroughRoot, runTokensThroughRoot, signingInThroughRoot, sessionsThroughRoot, logoutKeptFromAPrivateAddress, type Served } from '../testing/root-sign-in-behaviour.js';
import { CliClient } from '@koala/engine-core/cli-client';
import { login } from '@koala/cli/login';
import { claimsFor, runResourceOf } from '../lib/oidc.js';
import { decodeJwt } from 'jose';

const freshInstanceDb = await emptiedEachTime();
const freshRootDb = await emptiedEachTime();

interface Listening extends Served { server: http.Server }

async function serve(): Promise<Listening> {
  const app = express();
  const server = http.createServer((req, res) => { app(req, res); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server, app };
}

const world = rootSignInWorld<Listening>({
  databases: { root: freshRootDb, instance: freshInstanceDb },
  serve: () => serve(),
  reach: () => new InstanceReach({ open: true }),
  alias: (root) => root.url.replace('127.0.0.1', 'localhost'),
  revokedAt: () => new Date().toISOString(),
  goDown: async (served) => { await new Promise((resolve) => served.server.close(resolve)); },
  comeBack: async (served) => { await new Promise<void>((resolve) => served.server.listen(Number(new URL(served.url).port), '127.0.0.1', resolve)); },
});

afterEach(async () => {
  await new Promise((resolve) => world.root.server.close(resolve));
  await new Promise((resolve) => world.instance.server.close(resolve));
  await new Promise((resolve) => world.app.server.close(resolve));
});

describe('signing in on an instance through root\'s OpenID provider', () => {
  signingInThroughRoot(world);
  runTokensThroughRoot(world);
  runBearersThroughRoot(world);

  it('in production never sends a logout to an address the instance made up on this machine or a private network', async () => {
    await logoutKeptFromAPrivateAddress(world, new InstanceReach({ open: false, domain: 'koala.dev' }));
  });

  sessionsThroughRoot(world);
});

describe('machines as clients of root', () => {
  machinesThroughRoot(world);
});

describe('signing in to an app through root, by who it is shared with', () => {
  appSignInThroughRoot(world);
});

describe('what an instance asks root for with what root signed', () => {

  it('lets the instance\'s own clients ask root about its watch and its updates with its service token', async () => {
    world.root.app.use('/api/instances', express.json(), instancesRouter({ instances: world.rootService, chart: async () => '' }));
    world.signIn.keepRegistering(() => undefined);
    const asInstance = { rootUrl: world.root.url, instanceId: 'inst-u1', token: rootTokenOf(world.signIn)! };
    expect(await new InstanceWatchSetting(asInstance).read()).toMatchObject({ notifyWhenUnreachable: true });
    expect(await new InstanceWatchSetting(asInstance).set(false)).toMatchObject({ notifyWhenUnreachable: false });
    const updates = new InstanceUpdates(asInstance, async () => { throw new Error('this instance was installed without a check-in, so nothing reads its jobs'); });
    expect(await updates.view()).toMatchObject({ auto: true });
    expect(await updates.findings()).toEqual({ findings: [] });
    await expect(new InstanceWatchSetting({ ...asInstance, instanceId: 'inst-other' }).read()).rejects.toMatchObject({ status: 401 });
  });

});

describe('the Koala CLI as a public client of root', () => {
  it('signs a person in through a loopback redirect with PKCE, and the tokens are theirs', async () => {
    const { rootJar } = await world.signInAs('u1');
    const client = new CliClient({ rootUrl: world.root.url });
    const loopback = await serve();
    // The loopback redirect uri is the server's origin, with no trailing path: root
    // matches it to the registered http://127.0.0.1 by host once the port is dropped.
    const redirectUri = loopback.url;
    const session = await client.startLoopback(redirectUri);
    // The browser: follow the authorize url with the person's root session until the
    // redirect reaches the loopback server the CLI bound.
    let next = new URL(session.authorizeUrl);
    while (next.origin !== new URL(redirectUri).origin) {
      const answer = await fetch(next, { redirect: 'manual', headers: { cookie: cookieOf(rootJar) } });
      remember(rootJar, answer);
      const location = answer.headers.get('location');
      if (!location) throw new Error(`root answered ${answer.status} with no way on: ${await answer.text()}`);
      next = new URL(location, next);
    }
    const code = next.searchParams.get('code');
    expect(next.searchParams.get('state')).toBe(session.state);
    expect(code).toBeTruthy();
    const tokens = await client.exchangeCode(code as string, session);
    expect(tokens.accessToken).toBeTruthy();
    expect(tokens.idToken).toBeTruthy();
    expect(tokens.refreshToken).toBeTruthy();
    const claims = decodeJwt(tokens.idToken) as Record<string, unknown>;
    expect(claims.sub).toBe('u1');
    expect(claims.email).toBe('u1@example.com');
    // The refresh token keeps the CLI signed in without the person again.
    const renewed = await client.refresh(tokens.refreshToken);
    expect(renewed.accessToken).toBeTruthy();
    expect(renewed.idToken).toBeTruthy();
    await new Promise((resolve) => loopback.server.close(resolve));
  });

  it('offers a device sign-in to a machine with no browser: a code, a page, and a grant root will honour', async () => {
    await world.signInAs('u1');
    const client = new CliClient({ rootUrl: world.root.url });
    const request = await client.startDevice();
    // Root handed the CLI a code to poll and a code for the person to type.
    expect(request.deviceCode).toBeTruthy();
    expect(request.userCode).toMatch(/^[A-Z0-9]+-[A-Z0-9]+$/);
    expect(request.expiresIn).toBeGreaterThan(0);
    expect(request.interval).toBeGreaterThan(0);
    // The page the person opens lives on root, and names the code for them.
    const page = new URL(request.verificationUriComplete ?? request.verificationUri);
    expect(page.origin).toBe(new URL(world.root.url).origin);
    expect(page.pathname).toContain('/oidc/device');
    const offered = new URL(request.verificationUriComplete ?? request.verificationUri);
    expect(offered.searchParams.get('user_code')).toBe(request.userCode);
    // Polling before the person confirms is a clean "not yet", not an error.
    await expect(client.pollDevice(request.deviceCode, { deadlineMs: Date.now() + 1_000, intervalMs: 100 }))
      .rejects.toMatchObject({ name: 'CliClientError' });
  });

  it('lets the login command sign a person in: it opens the browser, the loopback catches the code, and the tokens belong to the person', async () => {
    const { rootJar } = await world.signInAs('u1');
    // The browser the login command opens: follow root's redirects with the
    // person's session until the redirect carries the code to the loopback the CLI
    // bound, then load it so the CLI's server catches the code.
    const openBrowser = async (url: string): Promise<void> => {
      let next = new URL(url);
      while (!next.searchParams.has('code')) {
        const answer = await fetch(next, { redirect: 'manual', headers: { cookie: cookieOf(rootJar) } });
        remember(rootJar, answer);
        const location = answer.headers.get('location');
        if (!location) return;
        next = new URL(location, next);
      }
      await fetch(next, { redirect: 'manual' });
    };
    const tokens = await login({ rootUrl: world.root.url, openBrowser });
    expect(tokens.accessToken).toBeTruthy();
    expect(tokens.refreshToken).toBeTruthy();
    const claims = decodeJwt(tokens.idToken) as Record<string, unknown>;
    expect(claims.sub).toBe('u1');
    expect(claims.email).toBe('u1@example.com');
  });
});

describe('the Koala token the CLI takes from root for the person it acts for', () => {
  // Sign the CLI in as the person and hand back its root tokens; the id token is
  // what the CLI trades for a five-minute token to one of the person's Koalas.
  const cliTokensAs = async (person: string) => {
    const { rootJar } = await world.signInAs(person);
    const openBrowser = async (page: string): Promise<void> => {
      let next = new URL(page);
      while (!next.searchParams.has('code')) {
        const answer = await fetch(next, { redirect: 'manual', headers: { cookie: cookieOf(rootJar) } });
        remember(rootJar, answer);
        const location = answer.headers.get('location');
        if (!location) return;
        next = new URL(location, next);
      }
      await fetch(next, { redirect: 'manual' });
    };
    return login({ rootUrl: world.root.url, openBrowser });
  };
  const asBearer = (token: string) => fetch(`${world.instance.url}/api/whoami`, { headers: { authorization: `Bearer ${token}` } });
  const joined = async (person: string, project: string) => {
    await world.rootDb.accounts.saveInvite({ id: `i-${person}-${project}`, codeHash: `h-${person}-${project}`, createdBy: 'u1', createdAt: '2026-12-18T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', email: `${person}@example.com`, project: { instanceId: 'inst-u1', projectId: project, name: project, role: 'collaborator' } });
    expect(await world.rootDb.accounts.joinByInvite(`h-${person}-${project}`, person, '2026-12-18T01:00:00.000Z')).toBe(true);
  };

  it('lets the owner take a five-minute token to their own Koala and talk to it as themselves', async () => {
    await world.signIn.register();
    const tokens = await cliTokensAs('u1');
    const { accessToken } = await new CliClient({ rootUrl: world.root.url }).koalaToken(tokens.idToken, 'inst-u1');
    const payload = decodeJwt(accessToken) as Record<string, unknown>;
    expect(payload.sub).toBe('u1');
    expect(payload.aud).toContain(runResourceOf('inst-u1'));
    expect(String(payload.scope).split(/\s+/)).toContain('koala:cli');
    const me = await asBearer(accessToken);
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ id: 'u1', claims: claimsFor({ id: 'u1' }, { kind: 'instance', owner: 'u1' }) });
  });

  it('lets a collaborator take a token to a Koala shared with them, with their own claims and none of the owner\'s', async () => {
    await world.signIn.register();
    await joined('u2', 'p1');
    const tokens = await cliTokensAs('u2');
    const { accessToken } = await new CliClient({ rootUrl: world.root.url }).koalaToken(tokens.idToken, 'inst-u1');
    const me = await asBearer(accessToken);
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ id: 'u2', claims: claimsFor({ id: 'u2' }, { kind: 'instance', owner: 'u1' }, { projects: [{ project: 'p1' }], apps: [] }) });
  });

  it('refuses a Koala nobody shared, saying whose it is, and issues no token to it', async () => {
    await world.signIn.register();
    const tokens = await cliTokensAs('u2');
    await expect(new CliClient({ rootUrl: world.root.url }).koalaToken(tokens.idToken, 'inst-u1'))
      .rejects.toThrow(/is not shared with the person the CLI acts for/);
  });
});
