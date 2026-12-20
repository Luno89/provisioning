import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { localCommands, waiting, untilFound } from '@koala/provision';
import { containerProvider, containersOn, throwawayLabel, type ContainerContext, type ContainerProvider } from '@koala/provision/testing';
import { ODOO_ADMIN_PASSWORD_ENV, ODOO_DATABASE_SETUP, ODOO_FILESTORE } from 'cdktf-infra/odoo-database';
import { generateKey, type DeploymentMetadata } from '../../platform/index.js';
import { ODOO_20_VARS } from '../../projects/lib/project-templates.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { appSigningKeysFrom, generateAppSigningKey, generateIdentityKey, identityKeysFrom } from '../lib/identity-token.js';
import { backchannelLogoutUriOf, INTERACTION_PATH, OIDC_PATH } from '../lib/oidc.js';
import { rootWebFor } from '../testing/root-web.js';
import { unwatchedMachineTokens } from '../testing/registration-code.js';
import { AppSignIn } from './AppSignIn.js';
import { InstanceReach } from './InstanceReach.js';
import { RootProvider } from './RootProvider.js';

const execFileAsync = promisify(execFile);

const ODOO_IMAGE = ODOO_20_VARS.odooImage;
const POSTGRES_IMAGE = 'docker.io/library/postgres:16.4@sha256:e62fbf9d3e2b49816a32c400ed2dba83e3b361e6833e624024309c35d334b412';

const OWNER = {
  id: 'owner-odoo-1',
  email: 'owner@example.com',
  emailVerified: true,
  twoFactorEnabled: false,
  createdAt: '2026-12-10T00:00:00.000Z',
};

const COLLABORATOR = { ...OWNER, id: 'collab-odoo-1', email: 'cy@example.com' };
const STRANGER = { ...OWNER, id: 'stranger-odoo-1', email: 'dee@example.com' };
const PROJECT = 'proj-odoo';
let signingIn = OWNER.id;

const ctx: ContainerContext = { commands: localCommands(process.env) };
const quiet = { line: () => undefined };
let rootServer: http.Server | undefined;
let rootPort = 0;
let pgPort = 0;
let odooPort = 0;
let pgContainer: ContainerProvider | undefined;
let odooContainer: ContainerProvider | undefined;
let pgContainerName = '';
let odooContainerName = '';
let filestoreVolume = '';
let databaseStepsSaid: string[] = [];
let databaseStepRefused = '';
const DB_PASSWORD = `pg-${randomUUID()}`;
const ADMIN_PASSWORD = `admin-${randomUUID()}`;
let setupCommand: readonly string[] = [];
let clientSecret = '';
let appSignIn!: AppSignIn;
let rootDb!: ReturnType<typeof memoryDatabase>;

function cookieJar() {
  const cookies = new Map<string, string>();
  return {
    capture(res: Response) {
      for (const line of res.headers.getSetCookie()) {
        const pair = line.split(';')[0] ?? '';
        const eq = pair.indexOf('=');
        if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    },
    header(): string {
      return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    clear() {
      cookies.clear();
    },
  };
}

function containerOf(name: string, image: string, run: string[], command: string[]): ContainerProvider {
  return containerProvider({ name, image, run: [...throwawayLabel(), ...run], command, publish: [] });
}

beforeAll(async () => {
  const suffix = randomUUID().slice(0, 8);
  pgPort = await portToHandOn();
  odooPort = await portToHandOn();
  pgContainerName = `koala-odoo-pg-${suffix}`;
  odooContainerName = `koala-odoo-web-${suffix}`;
  filestoreVolume = `koala-odoo-filestore-${suffix}`;

  const db = memoryDatabase();
  rootDb = db;
  await db.accounts.saveUser(OWNER);
  await db.accounts.saveUser(COLLABORATOR);
  await db.accounts.saveUser(STRANGER);
  await db.accounts.saveInvite({ id: 'odoo-invite', codeHash: 'odoo-invite-hash', createdBy: OWNER.id, createdAt: '2026-12-18T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', email: COLLABORATOR.email, project: { instanceId: 'inst-proof', projectId: PROJECT, name: 'Shop', role: 'collaborator' } });
  if (!(await db.accounts.joinByInvite('odoo-invite-hash', COLLABORATOR.id, '2026-12-18T01:00:00.000Z'))) throw new Error('the collaborator could not join the Odoo\'s project');

  const dataKey = generateKey();
  const appSigning = appSigningKeysFrom(generateAppSigningKey());
  const rootApp = express();
  let rp!: RootProvider;

  rootServer = http.createServer(rootApp);
  await new Promise<void>((done) => rootServer!.listen(0, '127.0.0.1', done));
  rootPort = (rootServer.address() as AddressInfo).port;
  const rootUrl = `http://127.0.0.1:${rootPort}`;
  const issuer = `${rootUrl}${OIDC_PATH}`;

  rp = new RootProvider({
    issuer,
    signing: identityKeysFrom(generateIdentityKey()),
    appSigning,
    cookieKey: 'odoo-container-proof-cookie-key-at-least-32',
    proxied: false,
    reach: new InstanceReach({ open: true }),
    web: rootWebFor(rootUrl),
    dataKey,
    machineTokens: unwatchedMachineTokens,
  }, db);

  rootApp.get(`${INTERACTION_PATH}/:uid`, (req, res, next) => {
    void rp.continueInteraction(req, res, { accountId: signingIn, sessionAt: Date.now() }).then((again) => {
      if (again) throw new Error(`root asked ${signingIn} to sign in again at ${again.resume}`);
    }).catch(next);
  });
  rootApp.use(OIDC_PATH, rp.provider.callback());

  const dep: DeploymentMetadata = {
    id: 'dep-odoo-proof',
    name: 'odoo',
    clusterId: 'c1',
    ownerId: OWNER.id,
    strategy: 'native',
    appType: 'odoo',
    gitappProjectId: PROJECT,
    status: 'running',
    isExposedLocally: true,
    localExposureUrl: `http://odoo.localhost:${odooPort}`,
  };
  await db.infrastructure.saveDeployment(dep);

  appSignIn = new AppSignIn({
    db,
    rootUrl,
    dataKey,
    clients: {
      create: async (input) => {
        if (input.kind !== 'app-sso') throw new Error('expected app-sso');
        const redirectUris = input.hosts.map((host) => `${host.replace(/\/+$/, '')}/auth_oauth/signin`);
        const created = await rp.createAppClient({
          instanceId: 'inst-proof',
          ownerId: OWNER.id,
          deploymentId: input.deploymentId,
          kind: 'app-sso',
          name: input.name,
          appType: input.appType,
          authMethod: 'client_secret_basic',
          projectId: input.projectId,
          redirectUris,
          backchannelLogoutUri: backchannelLogoutUriOf(redirectUris, input.backChannelPath),
        });
        return { ...created, issuer, tokenEndpoint: `${issuer}/token` };
      },
      updateHosts: async (clientId, hosts, about) => {
        const redirectUris = hosts.map((host) => `${host.replace(/\/+$/, '')}/auth_oauth/signin`);
        const updated = await rp.updateAppSignInClient('inst-proof', clientId, { redirectUris, projectId: about.projectId, backchannelLogoutUri: backchannelLogoutUriOf(redirectUris, about.backChannelPath) });
        if (!updated) throw new Error('client missing');
        return updated;
      },
      revokeForDeployment: async (deploymentId) => {
        await rp.revokeDeploymentAppClients('inst-proof', deploymentId);
      },
    },
  });

  const ensured = await appSignIn.ensure(dep.id);
  if (!ensured || 'waiting' in ensured) throw new Error(`the exposed Odoo got no sign-in: ${JSON.stringify(ensured)}`);
  const bundle = ensured.bundle;
  clientSecret = bundle.secretData.KOALA_OIDC_CLIENT_SECRET!;
  expect(bundle.mounts).toEqual([]);
  setupCommand = bundle.afterReady[0]!.command;

  pgContainer = containerOf(
    pgContainerName,
    POSTGRES_IMAGE,
    [
      '--network', 'host',
      '-e', 'POSTGRES_USER=odoo',
      '-e', `POSTGRES_PASSWORD=${DB_PASSWORD}`,
      '-e', 'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256',
      '-e', 'POSTGRES_DB=postgres',
    ],
    ['-p', String(pgPort)],
  );
  await pgContainer.start(ctx, quiet);

  await untilFound('postgres ready for Odoo 20', async () => {
    try {
      await execFileAsync('docker', ['exec', pgContainerName, 'pg_isready', '-h', '127.0.0.1', '-p', String(pgPort), '-U', 'odoo']);
      return true;
    } catch {
      return waiting('pg_isready not ready yet');
    }
  }, () => pgContainer!.ended(ctx, quiet));

  const envArgs: string[] = [
    '-e', 'PGHOST=127.0.0.1',
    '-e', `PGPORT=${pgPort}`,
    '-e', 'PGUSER=odoo',
    '-e', `PGPASSWORD=${DB_PASSWORD}`,
    '-e', 'PGDATABASE=odoo',
  ];
  for (const entry of bundle.env) {
    const value = entry.secretKey ? bundle.secretData[entry.secretKey]! : (entry.value ?? '');
    envArgs.push('-e', `${entry.name}=${value}`);
  }

  await execFileAsync('docker', ['volume', 'create', ...throwawayLabel(), filestoreVolume]);
  const [shell, ...script] = ODOO_DATABASE_SETUP;
  const databaseStep = (pgPassword: string) => ['--network', 'host', ...envArgs, '-e', `PGPASSWORD=${pgPassword}`, '-e', `${ODOO_ADMIN_PASSWORD_ENV}=${ADMIN_PASSWORD}`,
    '-v', `${filestoreVolume}:${ODOO_FILESTORE}`, '--entrypoint', shell!, ODOO_IMAGE, ...script];
  databaseStepsSaid.push(await containersOn(ctx.commands).runToEnd(databaseStep(DB_PASSWORD)));
  databaseStepsSaid.push(await containersOn(ctx.commands).runToEnd(databaseStep(DB_PASSWORD)));
  const refusal: string[] = [];
  databaseStepRefused = await containersOn(ctx.commands, { line: (line) => { refusal.push(line); } }).runToEnd(databaseStep('not-this-deploys')).then(
    (said) => `it ran: ${said}`,
    () => refusal.join('\n'),
  );

  odooContainer = containerOf(
    odooContainerName,
    ODOO_IMAGE,
    [
      '--network', 'host',
      '-v', `${filestoreVolume}:${ODOO_FILESTORE}`,
      ...envArgs,
    ],
    [
      '--database=odoo',
      '--db-filter=^odoo$',
      '--no-database-list',
      '--proxy-mode',
      '--http-interface=127.0.0.1',
      `--http-port=${odooPort}`,
    ],
  );
  await odooContainer.start(ctx, quiet);

  await untilFound('Odoo 20 HTTP ready', async () => {
    try {
      const res = await fetch(`http://127.0.0.1:${odooPort}/web/health`);
      return res.status === 200 ? true : waiting(`health answered ${res.status}`);
    } catch {
      return waiting('Odoo HTTP port not listening yet');
    }
  }, () => odooContainer!.ended(ctx, quiet));
}, 240_000);

afterAll(async () => {
  if (odooContainer?.remove) await odooContainer.remove(ctx, quiet);
  if (filestoreVolume) await execFileAsync('docker', ['volume', 'rm', filestoreVolume]).catch((err: Error) => { if (!/no such volume/i.test(err.message)) throw err; });
  if (pgContainer?.remove) await pgContainer.remove(ctx, quiet);
  if (rootServer) await new Promise<void>((done) => rootServer!.close(() => done()));
}, 60_000);

describe('real Odoo 20 container signing in through real RootProvider (PKCE S256 + RS256)', () => {
  it('serves its own sign-in page from the database its setup step made, before and without Koala\'s sign-in, and the step run again leaves that database as it is', async () => {
    expect(databaseStepsSaid[1]).toContain('Odoo\'s database odoo is already set up');
    const login = await fetch(`http://odoo.localhost:${odooPort}/web/login`, { redirect: 'manual' });
    expect(login.status, `Odoo answered /web/login with ${login.status} to ${login.headers.get('location') ?? ''}`).toBe(200);
    expect(await login.text()).toContain('name="login"');
    const selector = await fetch(`http://odoo.localhost:${odooPort}/web`, { redirect: 'manual' });
    expect(selector.headers.get('location') ?? '').not.toContain('/web/database/selector');
  }, 60_000);

  it('gives the administrator the deploy\'s password once, and refuses a Postgres password that is not the deploy\'s with why', async () => {
    expect(databaseStepsSaid[0]).toContain('Set Odoo\'s administrator password to this deploy\'s own');
    expect(databaseStepsSaid[1]).not.toContain('Set Odoo\'s administrator password');
    expect(databaseStepRefused).toContain('Postgres refuses this deploy\'s password');
    const signIn = async (password: string) => {
      const res = await fetch(`http://odoo.localhost:${odooPort}/web/session/authenticate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: { db: 'odoo', login: 'admin', password } }),
      });
      return await res.json() as { result?: { uid?: number }; error?: unknown };
    };
    expect((await signIn(ADMIN_PASSWORD)).result?.uid).toBe(2);
    expect((await signIn('admin')).result?.uid).toBeUndefined();
  }, 60_000);

  it('auto-redirects /web/login to root with PKCE S256, completes code exchange + RS256 JWKS verification, lands as admin, and keeps client secret out of Postgres', async () => {
    await execFileAsync('docker', ['exec', odooContainerName, ...setupCommand]);
    await execFileAsync('docker', ['exec', odooContainerName, ...setupCommand]);
    const odooJar = cookieJar();
    const rootJar = cookieJar();
    const odooBase = `http://odoo.localhost:${odooPort}`;

    let loginUrl = `${odooBase}/web/login`;
    let authLocation = '';
    for (let hop = 0; hop < 4; hop += 1) {
      const loginRes = await fetch(loginUrl, {
        redirect: 'manual',
        headers: odooJar.header() ? { cookie: odooJar.header() } : {},
      });
      odooJar.capture(loginRes);
      expect([302, 303], `expected redirect from ${loginUrl}, got ${loginRes.status}: ${(await loginRes.clone().text()).slice(0, 300)}`).toContain(loginRes.status);
      const loc = loginRes.headers.get('location') ?? '';
      const resolved = new URL(loc, loginUrl).toString();
      if (!resolved.startsWith(odooBase)) {
        authLocation = resolved;
        break;
      }
      loginUrl = resolved;
    }
    expect(authLocation, `Odoo did not auto-redirect to root OIDC (last url: ${loginUrl})`).toBeTruthy();
    const authUrl = new URL(authLocation);
    expect(authUrl.pathname).toBe(`${OIDC_PATH}/auth`);
    expect(authUrl.searchParams.get('response_type')).toBe('code');
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl.searchParams.get('code_challenge')).toBeTruthy();
    expect(authUrl.searchParams.get('nonce')).toBeTruthy();
    expect(authUrl.searchParams.get('redirect_uri')).toBe(`${odooBase}/auth_oauth/signin`);

    let nextUrl = authLocation;
    let callbackUrl = '';
    for (let hop = 0; hop < 8; hop += 1) {
      const res = await fetch(nextUrl, {
        redirect: 'manual',
        headers: rootJar.header() ? { cookie: rootJar.header() } : {},
      });
      rootJar.capture(res);
      expect([302, 303], `unexpected status ${res.status} at ${nextUrl}: ${await res.clone().text()}`).toContain(res.status);
      const loc = res.headers.get('location') ?? '';
      const resolved = new URL(loc, nextUrl).toString();
      if (resolved.startsWith(`${odooBase}/auth_oauth/signin`)) {
        callbackUrl = resolved;
        break;
      }
      nextUrl = resolved;
    }
    expect(callbackUrl).toContain('code=');
    expect(callbackUrl).toContain('state=');

    const badStateUrl = new URL(callbackUrl);
    const parsedState = JSON.parse(badStateUrl.searchParams.get('state')!) as Record<string, unknown>;
    badStateUrl.searchParams.set('state', JSON.stringify({ ...parsedState, k: 'forged-csrf' }));
    const forgedRes = await fetch(badStateUrl.toString(), { redirect: 'manual' });
    expect(forgedRes.status).toBe(303);
    expect(forgedRes.headers.get('location')).toContain('oauth_error=3');

    const cbRes = await fetch(callbackUrl, {
      redirect: 'manual',
      headers: { cookie: odooJar.header() },
    });
    expect(cbRes.status).toBe(303);
    odooJar.capture(cbRes);
    const landed = cbRes.headers.get('location') ?? '';
    expect(landed).not.toContain('oauth_error');
    expect(new URL(landed, odooBase).pathname).toMatch(/^\/(odoo|web)/);

    const sessionRes = await fetch(`${odooBase}/web/session/get_session_info`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: odooJar.header(),
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: {} }),
    });
    expect(sessionRes.status).toBe(200);
    const sessionBody = await sessionRes.json() as { result?: { uid?: number; username?: string; is_admin?: boolean; is_system?: boolean } };
    expect(sessionBody.result?.uid).toBe(2);
    expect(sessionBody.result?.username).toBe(OWNER.email);
    expect(sessionBody.result?.is_admin).toBe(true);
    expect(sessionBody.result?.is_system).toBe(true);

    const { stdout: dbDump } = await execFileAsync('docker', [
      'exec', '-e', `PGPASSWORD=${DB_PASSWORD}`, pgContainerName, 'psql', '-h', '127.0.0.1', '-p', String(pgPort), '-U', 'odoo', '-d', 'odoo',
      '-tAc', 'SELECT row_to_json(auth_oauth_provider) FROM auth_oauth_provider',
    ]);
    expect(dbDump).toContain('Koala');
    expect(dbDump).not.toContain(clientSecret);
  }, 60_000);

  type OdooSession = { uid?: number | false | null; username?: string; is_admin?: boolean; is_system?: boolean };
  const sessionHeld = async (cookie: string): Promise<OdooSession> => {
    const info = await fetch(`http://odoo.localhost:${odooPort}/web/session/get_session_info`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: {} }),
    });
    const body = (await info.json()) as { result?: OdooSession; error?: { data?: { name?: string } } };
    return body.result ?? { uid: false, username: body.error?.data?.name ?? 'refused' };
  };
  const odooAccount = async (login: string): Promise<string> => {
    const { stdout } = await execFileAsync('docker', [
      'exec', '-e', `PGPASSWORD=${DB_PASSWORD}`, pgContainerName, 'psql', '-h', '127.0.0.1', '-p', String(pgPort), '-U', 'odoo', '-d', 'odoo',
      '-tAc', `SELECT active FROM res_users WHERE login = '${login}'`,
    ]);
    return stdout.trim();
  };
  const inOdooContainer = async (_app: unknown, container: string, command: readonly string[]): Promise<void> => {
    if (container !== 'odoo') throw new Error(`Odoo's description named the container ${container}, which this Odoo does not have`);
    await execFileAsync('docker', ['exec', odooContainerName, ...command]);
  };

  const signInToOdoo = async (who: string): Promise<{ session: OdooSession; cookie: string } | { landed: string }> => {
    signingIn = who;
    const odooJar = cookieJar();
    const rootJar = cookieJar();
    const odooBase = `http://odoo.localhost:${odooPort}`;
    const follow = async (at: string): Promise<string> => {
      const onOdoo = at.startsWith(odooBase);
      const jar = onOdoo ? odooJar : rootJar;
      const res = await fetch(at, { redirect: 'manual', headers: jar.header() ? { cookie: jar.header() } : {} });
      jar.capture(res);
      const location = res.headers.get('location');
      if (!location || ![302, 303].includes(res.status)) throw new Error(`${at} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const resolved = new URL(location, at).toString();
      return onOdoo && new URL(at).pathname === '/auth_oauth/signin' ? resolved : follow(resolved);
    };
    const landed = await follow(`${odooBase}/web/login`);
    if (landed.includes('oauth_error')) return { landed };
    return { session: await sessionHeld(odooJar.header()), cookie: odooJar.header() };
  };

  it('makes someone on the Odoo\'s project an account of their own the first time they sign in through root, an admin by default, and finds the same account the next time', async () => {
    await execFileAsync('docker', ['exec', odooContainerName, ...setupCommand]);
    const first = await signInToOdoo(COLLABORATOR.id);
    expect(first).toMatchObject({ session: { username: COLLABORATOR.email, is_admin: true, is_system: true } });
    if (!('session' in first)) return;
    expect(first.session.uid).not.toBe(2);
    expect(await signInToOdoo(COLLABORATOR.id)).toMatchObject({ session: { uid: first.session.uid, username: COLLABORATOR.email } });
    expect(await signInToOdoo(OWNER.id)).toMatchObject({ session: { uid: 2, username: OWNER.email, is_system: true } });
  }, 120_000);

  it('ends someone\'s open Odoo session when they sign out everywhere, by the command Odoo\'s description names, and keeps their account for their next sign-in', async () => {
    await execFileAsync('docker', ['exec', odooContainerName, ...setupCommand]);
    const held = await signInToOdoo(COLLABORATOR.id);
    if (!('cookie' in held)) throw new Error(`the collaborator could not sign in: ${held.landed}`);
    const owners = await signInToOdoo(OWNER.id);
    if (!('cookie' in owners)) throw new Error(`the owner could not sign in: ${owners.landed}`);
    expect(await sessionHeld(held.cookie)).toMatchObject({ uid: held.session.uid });

    await appSignIn.revoked({ personId: COLLABORATOR.id, because: 'signed-out-everywhere', at: new Date().toISOString() }, inOdooContainer);

    expect((await sessionHeld(held.cookie)).uid).toBeFalsy();
    expect(await sessionHeld(owners.cookie)).toMatchObject({ uid: 2 });
    expect(await odooAccount(COLLABORATOR.email)).toBe('t');
    expect(await signInToOdoo(COLLABORATOR.id)).toMatchObject({ session: { uid: held.session.uid, is_system: true } });
  }, 180_000);

  it('makes no account for someone the Odoo is not shared with: root refuses them and Odoo says the sign-in failed', async () => {
    await execFileAsync('docker', ['exec', odooContainerName, ...setupCommand]);
    expect(await signInToOdoo(STRANGER.id)).toEqual({ landed: expect.stringContaining('oauth_error') as unknown });
    const { stdout } = await execFileAsync('docker', [
      'exec', '-e', `PGPASSWORD=${DB_PASSWORD}`, pgContainerName, 'psql', '-h', '127.0.0.1', '-p', String(pgPort), '-U', 'odoo', '-d', 'odoo',
      '-tAc', `SELECT count(*) FROM res_users WHERE login = '${STRANGER.email}'`,
    ]);
    expect(stdout.trim()).toBe('0');
  }, 60_000);

  it('removed from the project, someone\'s open Odoo session ends at once, their account is disabled with its data kept, and root no longer signs them in', async () => {
    await execFileAsync('docker', ['exec', odooContainerName, ...setupCommand]);
    const held = await signInToOdoo(COLLABORATOR.id);
    if (!('cookie' in held)) throw new Error(`the collaborator could not sign in: ${held.landed}`);
    expect(await rootDb.accounts.removeShare({ instanceId: 'inst-proof', to: { kind: 'project', id: PROJECT }, personId: COLLABORATOR.id })).toMatchObject({ personId: COLLABORATOR.id });

    await appSignIn.revoked({ personId: COLLABORATOR.id, because: 'removed-from-project', projectId: PROJECT, at: new Date().toISOString() }, inOdooContainer);

    expect((await sessionHeld(held.cookie)).uid).toBeFalsy();
    expect(await odooAccount(COLLABORATOR.email)).toBe('f');
    expect(await signInToOdoo(COLLABORATOR.id)).toEqual({ landed: expect.stringContaining('oauth_error') as unknown });
    expect(await signInToOdoo(OWNER.id)).toMatchObject({ session: { uid: 2, is_system: true } });
  }, 180_000);
});
