import { leaseMongo } from '../platform/lib/mongo-lease.js';
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest';
import { fetchSide, followSignIn, handOff, sessionFrom, signedInLanding, type Hop, type Side } from '../platform/testing/handoff.js';
import { createDatabase } from '../platform/lib/db-interface.js';
import { databaseSettingsFrom } from '../platform/lib/settings.js';
import { encryptValue } from '../platform/lib/crypto.js';
import { loadKeys } from '../platform/lib/keys.js';
import { COLLABORATOR_ROLE } from '../platform/lib/permissions.js';
import { startThreeRoles, until, waiting, type ThreeRoles } from '../platform/testing/three-roles.js';
import { providerCallbackUrl } from '../accounts/lib/sign-in-providers.js';
import { startStandInIssuer, type StandInIssuer } from '../accounts/testing/stand-in-issuer.js';
import { interactionAt } from '../accounts/testing/interaction-driver.js';
import type { LoopbackRole } from '../platform/testing/roles-on-loopback.js';
import type { SmtpSink } from '../platform/testing/smtp-sink.js';

interface Answer { status: number; location: string; body: unknown }

async function call(url: string, init: { method?: string; body?: unknown; cookie?: string | undefined; headers?: Record<string, string> } = {}): Promise<Answer> {
  const response = await fetch(url, {
    method: init.method ?? 'GET',
    redirect: 'manual',
    headers: { ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(init.cookie ? { Cookie: init.cookie } : {}), ...(init.headers ?? {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await response.text();
  let body: unknown = text;
  try { body = JSON.parse(text) as unknown; } catch { body = text; }
  return { status: response.status, location: response.headers.get('location') ?? '', body };
}

const STAMP = Date.now().toString(36);
let roles: ThreeRoles;
let issuer: StandInIssuer;
let root: LoopbackRole;
let instance: LoopbackRole;
let mail: SmtpSink;
let owner: ThreeRoles['owner'];
let instanceId: string;
let mongoUri: string;
let databases: ThreeRoles['databases'];

const mailTo = (subject: RegExp) => until(`a mail with a subject matching ${subject}`, async () => mail.received.find((message) => subject.test(mail.subjectOf(message) ?? '')) ?? waiting(`${mail.received.length} mails received, subjects: ${mail.received.map((message) => mail.subjectOf(message)).join(' | ').slice(0, 200)}`));

async function signedUpAtRoot(email: string, inviteCode: string): Promise<string> {
  const asked = await call(`${root.url}/api/auth/register`, { method: 'POST', body: { email, password: `pw-${STAMP}-${email}-long`, inviteCode } });
  expect(asked.status, JSON.stringify(asked.body)).toBe(200);
  const codeMail = await until(`the sign-up code mail to ${email}`, async () => mail.received.find((message) => message.to.includes(email) && /sign-up code/i.test(mail.subjectOf(message) ?? '')) ?? waiting(`${mail.received.length} mails received, subjects: ${mail.received.map((message) => mail.subjectOf(message)).join(' | ').slice(0, 200)}`));
  const code = /\b(\d{6})\b/.exec(codeMail.data)?.[1];
  const signingUp = await interactionAt(root.url);
  const verified = await signingUp.signUp((asked.body as { verify: string }).verify, code);
  expect(verified.status, await verified.clone().text()).toBe(200);
  const cookie = (await signingUp.followed(((await verified.json()) as { next: string }).next)).cookie;
  if (!cookie) throw new Error(`${email} signed up at root and was given no session`);
  return cookie;
}

async function signedInThrough(from: Side, target: Side, first: string): Promise<{ session: string; callback: string; startCookie: string }> {
  const handed = await handOff(from, target, first);
  expect(signedInLanding(handed.exchange), `the sign-in did not land: ${handed.exchange.status} ${handed.exchange.body.slice(0, 300)}`).toBe(true);
  const session = sessionFrom(handed.exchange.setCookies);
  if (!session || !handed.callback || !handed.startCookie) throw new Error('the sign-in did not go through OpenID Connect');
  return { session, callback: handed.callback, startCookie: handed.startCookie };
}

beforeAll(async () => {
  roles = await startThreeRoles('across', {
    rootEnv: async (rootUrl) => {
      issuer = await startStandInIssuer({ redirectUris: [providerCallbackUrl(rootUrl, 'oidc')] });
      return { OIDC_ISSUER: issuer.issuer, OIDC_CLIENT_ID: issuer.clientId, OIDC_CLIENT_SECRET: issuer.clientSecret, OIDC_LABEL: 'Stand-in' };
    },
  });
  ({ root, instance, mail, owner, instanceId, mongoUri, databases } = roles);
});

afterAll(async () => {
  await roles?.close();
  await issuer?.close();
});

describe('signing in across root and an instance, each its own process', () => {
  it('root offers only the providers it is configured for, refuses a sign-up through one with no invite, makes the account with an invite and finds it again by its subject', async () => {
    const person = { sub: `provider-${STAMP}`, email: `provider-${STAMP}@across.test`, email_verified: true };
    const offered = (await call(`${root.url}/api/auth/sign-in`)).body as { providers: { id: string; label: string }[] };
    expect(offered.providers.find((provider) => provider.id === 'oidc')).toEqual({ id: 'oidc', label: 'Stand-in' });
    expect(offered.providers.some((provider) => provider.id === 'github')).toBe(false);
    const offeredNot = await interactionAt(root.url);
    expect((await offeredNot.ask(`${offeredNot.path}/provider/github`)).status).toBe(404);
    const throughProvider = async (invite?: string): Promise<{ session?: string | undefined; landed: string }> => {
      const interaction = await interactionAt(root.url);
      const started = await interaction.ask(`${interaction.path}/provider/oidc${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`);
      expect(started.status).toBe(302);
      const sentTo = new URL(started.headers.get('location')!);
      expect(sentTo.origin).toBe(issuer.issuer);
      expect(sentTo.searchParams.get('code_challenge_method')).toBe('S256');
      expect(sentTo.searchParams.get('nonce') && sentTo.searchParams.get('state')).toBeTruthy();
      const back = await issuer.authorize(sentTo.href);
      expect(`${back.origin}${back.pathname}`).toBe(providerCallbackUrl(root.url, 'oidc'));
      const finished = await interaction.ask(`${back.pathname}${back.search}`);
      expect(finished.status).toBe(302);
      const landed = await interaction.onward(finished, (location) => location.searchParams.has('authError') || location.hash.startsWith('#'));
      const held = [...interaction.jar].find(([name]) => /^(__Host-)?koala_sid$/.test(name));
      return { session: held ? `${held[0]}=${held[1]}` : undefined, landed: landed.href };
    };
    issuer.signInAs(person);
    const uninvited = await throughProvider();
    expect((await call(`${root.url}/api/auth/me`, { cookie: uninvited.session })).status).toBe(401);
    expect(new URL(uninvited.landed).searchParams.get('authError')).toMatch(/invite code is required/);
    const invite = await call(`${root.url}/api/admin/invites`, { method: 'POST', body: {}, cookie: owner.cookie });
    const invited = await throughProvider((invite.body as { code: string }).code);
    expect(invited.session).toBeTruthy();
    const madeAccount = (await call(`${root.url}/api/auth/me`, { cookie: invited.session })).body as { id: string; email: string; emailVerified: boolean };
    expect(madeAccount).toMatchObject({ email: person.email, emailVerified: true });
    issuer.signInAs({ ...person, email: `renamed-${person.email}`, email_verified: false });
    const again = await throughProvider();
    expect(((await call(`${root.url}/api/auth/me`, { cookie: again.session })).body as { id: string }).id).toBe(madeAccount.id);
  });

  it('each answers at its own address, root holds no one\'s work, and the instance starts a sign-in through root', async () => {
    for (const url of [root.url, instance.url]) expect((await call(`${url}/api/auth/sign-in`)).status).toBe(200);
    expect(((await call(`${instance.url}/api/auth/sign-in`)).body as { url: string }).url).toBe('/api/auth/oidc/start');
    expect((await call(`${instance.url}/api/conversations`)).status).toBe(401);
    expect(((await call(`${root.url}/api/auth/me`, { cookie: owner.cookie })).body as { id?: string }).id).toBe(owner.id);
    expect((await call(`${root.url}/api/identity/instance`, { cookie: owner.cookie })).body).toEqual({ instance: { id: instanceId, url: instance.url }, servesTenants: false });
    for (const path of ['/api/conversations', '/api/infrastructure', '/api/projects']) expect((await call(`${root.url}${path}`, { cookie: owner.cookie })).status).toBe(404);
  });

  let session = '';

  it('root signs the owner in to the instance by code, PKCE and state, once and only in the browser that started it; the instance makes no accounts', async () => {
    await until('root to send the owner on to the instance', async () => {
      const went = await call(`${root.url}/api/identity/go`, { cookie: owner.cookie });
      return went.location === `${instance.url}/api/auth/oidc/start` ? true : waiting(`root answered ${went.status} with location ${went.location}`);
    });
    const atInstance = fetchSide(instance.url);
    const signedIn = await signedInThrough(fetchSide(root.url, owner.cookie), atInstance, '/api/identity/go');
    expect((await atInstance(signedIn.callback, { cookie: signedIn.startCookie })).status).toBe(400);
    expect((await atInstance(signedIn.callback, { cookie: signedIn.session })).status).toBe(400);
    expect((await atInstance(signedIn.callback)).status).toBe(400);
    session = signedIn.session;
    expect((await call(`${instance.url}/api/conversations`, { cookie: session })).status).toBe(200);
    const me = (await call(`${instance.url}/api/auth/me`, { cookie: session })).body as { id: string; permissions?: Record<string, boolean> };
    expect(me.id).toBe(owner.id);
    expect(me.permissions?.['change-instance-settings']).toBe(true);
    for (const path of ['/api/auth/register', '/api/auth/login']) {
      expect((await call(`${instance.url}${path}`, { method: 'POST', body: {} })).status).toBe(401);
      expect((await call(`${instance.url}${path}`, { method: 'POST', body: {}, cookie: session })).status).toBe(404);
    }
  });

  it('someone else with a root account is sent nowhere by root and stopped at the instance\'s door', async () => {
    const invite = await call(`${root.url}/api/admin/invites`, { method: 'POST', body: {}, cookie: owner.cookie });
    const strangerCookie = await signedUpAtRoot(`stranger-${STAMP}@across.test`, (invite.body as { code: string }).code);
    expect((await call(`${root.url}/api/identity/go`, { cookie: strangerCookie })).status).toBe(404);
    const atTheDoor = await followSignIn(fetchSide(root.url, strangerCookie), fetchSide(instance.url), new URL(`${instance.url}/api/auth/oidc/start`)).catch((err: Error) => err);
    if (atTheDoor instanceof Error) expect(atTheDoor.message).toMatch(/root stopped the sign-in/);
    else expect(sessionFrom(atTheDoor.exchange.setCookies)).toBeUndefined();
  });

  it('the instance takes a fresh sign-in through root as the proof for the recovery kit, once, and root asks for it even with its own session live', async () => {
    const kit = { format: 'koala-recovery-kit', version: 1, domain: 'koala-root.dev', release: 'v2026.12.10', madeAt: '2026-12-11T10:05:00.000Z', settings: { DATA_KEY: 'k' } };
    const instanceDb = createDatabase(databaseSettingsFrom({ ...roles.keys, MONGO_URI: `${mongoUri}${databases.instance}` }));
    await instanceDb.init();
    try {
      await instanceDb.infrastructure.saveServerOrder({
        id: 'kit-order', ownerId: owner.id, provider: 'ovh', purpose: 'root', domain: 'koala-root.dev', ingressDomain: 'koala-people.app', acmeEmail: 'ops@koala-root.dev',
        dns: { domain: 'cloudflare', ingress: 'porkbun' }, state: 'ready', sealedRecoveryKit: encryptValue(JSON.stringify(kit), loadKeys(roles.keys).data), recoveryKitMadeAt: kit.madeAt,
        createdAt: '2026-12-11T00:00:00.000Z', updatedAt: '2026-12-11T00:00:00.000Z',
      });
    } finally {
      await instanceDb.close?.();
    }
    const download = () => call(`${instance.url}/api/server-orders/kit-order/recovery-kit`, { method: 'POST', body: {}, cookie: session });
    const me = async () => (await call(`${instance.url}/api/auth/me`, { cookie: session })).body as { confirmWith?: string; confirmedUntil?: number };

    const unproven = await download();
    expect(unproven.status, JSON.stringify(unproven.body)).toBe(403);
    expect(unproven.body).toEqual({ error: 'Sign in again through root to do this; that sign-in counts once, for five minutes' });
    expect(await me()).toMatchObject({ confirmWith: 'root-sign-in' });
    expect((await me()).confirmedUntil).toBeUndefined();

    const plain = await followSignIn(fetchSide(root.url, owner.cookie), fetchSide(instance.url), new URL(`${instance.url}/api/auth/oidc/start`));
    const plainSession = sessionFrom(plain.exchange.setCookies);
    expect(plainSession).toBeTruthy();
    expect((await call(`${instance.url}/api/server-orders/kit-order/recovery-kit`, { method: 'POST', body: {}, cookie: plainSession })).status).toBe(403);

    const rootJar = new Map<string, string>([owner.cookie.split('=') as [string, string]]);
    const kept = (answer: Hop) => {
      for (const line of answer.setCookies) {
        const pair = line.split(';')[0]!;
        const at = pair.indexOf('=');
        if (!pair.slice(at + 1) || /expires=Thu, 01 Jan 1970/i.test(line)) rootJar.delete(pair.slice(0, at));
        else rootJar.set(pair.slice(0, at), pair.slice(at + 1));
      }
      return answer;
    };
    const atRoot = async (path: string, body?: unknown) => kept(await fetchSide(root.url)(path, { cookie: [...rootJar].map(([name, value]) => `${name}=${value}`).join('; '), ...(body === undefined ? {} : { method: 'POST', body }) }));
    const onwardAtRoot = async (from: URL): Promise<URL> => {
      let next = from;
      while (next.origin === new URL(root.url).origin && !next.searchParams.has('resume')) {
        const hop = await atRoot(`${next.pathname}${next.search}`);
        expect([302, 303], `root stopped at ${next.pathname} with ${hop.status}: ${hop.body.slice(0, 300)}`).toContain(hop.status);
        next = new URL(hop.location, next);
      }
      return next;
    };

    const started = await call(`${instance.url}/api/auth/oidc/start?confirm=1&next=${encodeURIComponent('/infrastructure')}`, { cookie: session });
    expect(started.status).toBe(302);
    const authorize = new URL(started.location);
    expect(authorize.searchParams.get('max_age')).toBe('1');
    expect(authorize.searchParams.get('prompt')).toBe('login');
    const asked = await onwardAtRoot(authorize);
    expect(asked.origin, 'root went back to the instance without asking the person again').toBe(new URL(root.url).origin);
    expect(asked.searchParams.get('again')).toBe('1');
    const resume = asked.searchParams.get('resume')!;
    const wrong = await atRoot(`${resume}/login`, { email: owner.email, password: 'not the password at all' });
    expect(wrong.status).toBe(401);
    const proved = await atRoot(`${resume}/login`, { email: owner.email, password: owner.password });
    expect(proved.status, proved.body).toBe(200);
    const callback = await onwardAtRoot(new URL((JSON.parse(proved.body) as { next: string }).next, root.url));
    expect(callback.origin).toBe(new URL(instance.url).origin);
    const back = await call(`${instance.url}${callback.pathname}${callback.search}`, { cookie: session });
    expect(back.status, JSON.stringify(back.body)).toBe(302);
    expect(back.location).toBe('/#/infrastructure');
    expect((await me()).confirmedUntil).toBeGreaterThan(Date.now());

    const allowed = await call(`${instance.url}/api/server-orders/kit-order/recovery-kit`, { method: 'POST', body: {}, cookie: session });
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
    expect(allowed.body).toEqual(kit);
    expect((await me()).confirmedUntil).toBeUndefined();
    const reused = await download();
    expect(reused.status).toBe(403);
    expect(reused.body).toEqual({ error: 'Sign in again through root to do this; that sign-in counts once, for five minutes' });
    expect((await call(`${instance.url}${callback.pathname}${callback.search}`, { cookie: session })).status).toBe(400);
  });

  it('the instance has root send its mail with a service token, and root refuses a wrong credential', async () => {
    const sent = await call(`${instance.url}/api/notifications/test-email`, { method: 'POST', body: {}, cookie: session });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    await until('a mail to the owner', async () => (mail.received.some((message) => message.to.includes(owner.email)) ? true : waiting(`${mail.received.length} mails received, none to the owner`)));
    const forged = await call(`${root.url}/api/instances/mail`, { method: 'POST', body: { subject: 'x', text: 'x' }, headers: { 'X-Instance-Id': instanceId, Authorization: 'Bearer not-it' } });
    expect(forged.status).toBe(401);
  });

  it('root emails the owner once its instance has been gone past its threshold and once it is back; root gone shows on the instance and clears', async () => {
    onTestFailed(() => console.log(`mail: ${mail.received.map((message) => mail.subjectOf(message)).join(' | ')}\n── root ──\n${root.logs(80)}\n── instance ──\n${instance.logs(40)}`));
    const rootDown = async () => {
      const answer = await call(`${instance.url}/api/infrastructure`, { cookie: session });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return (answer.body as { dependencies: { dependency: string }[] }).dependencies.some((down) => down.dependency === 'root');
    };
    const rootLease = await leaseMongo(`${mongoUri}${databases.root}`);
    const rootClient = rootLease.client;
    const presentAtRoot = async () => {
      const watch = await rootClient.db(databases.root).collection('instanceWatches').findOne({ _id: instanceId as never }) as { presence?: boolean; reach?: { reachable?: boolean } } | null;
      return watch?.presence === true && watch.reach?.reachable === true ? true : waiting(`presence ${watch?.presence}, reachable ${watch?.reach?.reachable}`);
    };
    try {
      await until('root to see the instance present and reachable', presentAtRoot);
      expect(await rootDown()).toBe(false);
      await instance.stop();
      const down = await mailTo(new RegExp(`Your instance .*\\(${instanceId}\\) has not answered for \\d+ minutes`));
      expect(down.to).toEqual([owner.email]);
      await instance.start();
      await mailTo(new RegExp(`Your instance .*\\(${instanceId}\\) answers again`));
      await until('root to see the instance present and reachable again', presentAtRoot);
      await root.stop();
      await until('the instance to show root as down', async () => ((await rootDown()) ? true : waiting('the instance does not list root as down')));
      await root.start();
      await until('the instance to stop showing root as down', async () => ((await rootDown()) ? waiting('the instance still lists root as down') : true));
      await until('root, started again, to see the instance present and reachable', presentAtRoot);
    } finally {
      await rootLease.release();
    }
  });

  it('the owner puts someone on a project from their Koala; root makes their account with the invite, lists the project for them, and takes it away when the owner removes them', async () => {
    const instanceDb = createDatabase(databaseSettingsFrom({ ...roles.keys, MONGO_URI: `${mongoUri}${databases.instance}` }));
    await instanceDb.init();
    try {
      await instanceDb.projects.saveProject({ id: `shop-${STAMP}`, name: 'Shop', ownerId: owner.id, appType: 'gitapp', roles: [COLLABORATOR_ROLE], createdAt: '2026-12-19T00:00:00.000Z' });
    } finally {
      await instanceDb.close?.();
    }
    const email = `bo-${STAMP}@across.test`;
    const invited = await call(`${instance.url}/api/projects/shop-${STAMP}/people`, { method: 'POST', body: { email }, cookie: session });
    expect(invited.status, JSON.stringify(invited.body)).toBe(201);
    const code = new URL((invited.body as { link: string }).link.replace('/#/', '/')).searchParams.get('code');
    if (!code) throw new Error(`root's invite named no code: ${JSON.stringify(invited.body)}`);

    const bo = await signedUpAtRoot(email, code);
    const boId = ((await call(`${root.url}/api/auth/me`, { cookie: bo })).body as { id: string }).id;
    const projectsOn = async () => ((await call(`${root.url}/api/people/projects`, { cookie: bo })).body as { projects: unknown[] }).projects;
    expect(await projectsOn()).toEqual([{ instanceId, projectId: `shop-${STAMP}`, name: 'Shop', ownerEmail: owner.email, open: true }]);
    const listed = (await call(`${instance.url}/api/projects/shop-${STAMP}/people`, { cookie: session })).body as { members: Array<{ personId: string; email: string }>; invites: unknown[] };
    expect(listed.members.map((member) => [member.personId, member.email])).toEqual([[boId, email]]);
    expect(listed.invites).toEqual([]);

    const removed = await call(`${instance.url}/api/projects/shop-${STAMP}/people/${boId}`, { method: 'DELETE', cookie: session });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(await projectsOn()).toEqual([]);
  });

  it('signing out everywhere on root ends the instance\'s sessions at once, and revokes a run\'s grant', async () => {
    const run = await call(`${instance.url}/api/engine/runs`, { method: 'POST', body: { agent: 'koala', message: 'hello from the sign-in test' }, cookie: session });
    expect(run.status, JSON.stringify(run.body)).toBe(201);
    const runId = (run.body as { runId: string }).runId;
    const { client, release } = await leaseMongo(`${mongoUri}${databases.instance}`);
    const grantOf = async () => client.db(databases.instance).collection('runGrants').findOne({ runId }) as Promise<{ state: string; personId: string; revokedBecause?: string } | null>;
    try {
      await until('the run\'s grant to be live', async () => {
        const state = (await grantOf())?.state;
        return state === 'live' ? true : waiting(`the grant is ${state ?? 'not there'}`);
      });
      expect((await grantOf())?.personId).toBe(owner.id);
      expect((await call(`${root.url}/api/auth/sessions/end-others`, { method: 'POST', body: {}, cookie: owner.cookie })).status).toBe(200);
      await until('the instance to end the owner\'s session', async () => {
        const status = (await call(`${instance.url}/api/auth/me`, { cookie: session })).status;
        return status === 401 ? true : waiting(`the instance answers ${status}`);
      });
      await until('the run\'s grant to be revoked', async () => {
        const state = (await grantOf())?.state;
        return state === 'revoked' ? true : waiting(`the grant is ${state ?? 'not there'}`);
      });
      expect((await grantOf())?.revokedBecause).toBe('signed-out-everywhere');
    } finally {
      await release();
    }
  });
});
