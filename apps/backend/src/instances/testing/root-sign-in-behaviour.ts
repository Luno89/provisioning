import { beforeEach, expect, it, vi } from 'vitest';
import { reopening } from '@koala/engine-core/reopening';
import type { SessionData } from 'express-session';
import { asyncRoute, type Database } from '../../platform/index.js';
import type { Auth } from '../../platform/middleware/auth.js';
import type { BrowserPerson, HeldConfirmation } from '../../platform/lib/browser-session.js';
import { SIGN_IN_PASSWORD } from '../../accounts/testing/password-sign-in.js';
import type { DependencyId } from '../../platform/lib/dependencies.js';
import type { AccessRevoked } from '../../platform/lib/revocations.js';
import { sessionView, type Principal } from '../../platform/lib/permissions.js';
import { AccessRevocations } from '../../platform/services/AccessRevocations.js';
import { APP_SCOPE, appResourceOf, claimsFor, clientMetadata, CONFIRMING_MAX_AGE, LOGOUT_EVENT, publicJwkOf, RUN_TOKEN_SECONDS, runResourceOf, SERVICE_TOKEN_SECONDS } from '../lib/oidc.js';
import { generateIdentityKey, identityKeysFrom, type IdentityKeyPair } from '../lib/identity-token.js';
import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, decodeJwt, decodeProtectedHeader, jwtVerify, SignJWT } from 'jose';
import express from 'express';
import { clientKeysFrom, clientPublicJwkOf, KEY_REPLACEMENT_REFUSED, MACHINE_KEY_DAYS, MACHINE_REGISTRATION_REFUSED, MACHINE_SCOPE, machineClientOf, metricsClientFrom, METRICS_SCOPE, newClientKey, rootTokenUrlOf, type MachineClient, type MetricsClient } from '@koala/engine-core/root-client';
import { RootProvider } from '../services/RootProvider.js';
import { RootClient } from '../services/RootClient.js';
import type { InstanceReach } from '../services/InstanceReach.js';
import type { RootSignIn } from '../services/RootSignIn.js';
import type { BrowserSessions } from '../../platform/services/BrowserSessions.js';
import { grantsOver } from '../../engine/testing/run-grants.js';
import { rootWebFor } from './root-web.js';
import type { InstanceService } from '../services/InstanceService.js';
import { unwatchedMachineTokens, unwatchedSignIns } from './registration-code.js';
import {
  SESSION_ID_COOKIE, cookieOf, remember, rootSigning, servedThroughRoot, sessionIdOf, signInThroughRoot, type Jar, type Served, type ThroughRoot,
} from './through-root.js';

const whoCalls = (caller: { clientId: string; kind: string; until: number } | undefined): { clientId: string; kind: string } | undefined => {
  if (!caller) return undefined;
  const { until: _until, ...who } = caller;
  return who;
};

export const matching = (pattern: RegExp): unknown => expect.stringMatching(pattern);
export const anyTime: unknown = expect.any(Number);
export const having = (fields: Record<string, unknown>): unknown => expect.objectContaining(fields);

export const signedByRoot = (claims: Record<string, unknown>, typ: string): Promise<string> =>
  new SignJWT(claims).setProtectedHeader({ alg: 'Ed25519', typ, kid: rootSigning.kid }).sign(rootSigning.privateKey);

export { SESSION_ID_COOKIE, cookieOf, remember, sessionIdOf, type Jar, type Served };

export interface SignInWorldOptions<S extends Served> {
  databases: { root: () => Promise<Database>; instance: () => Promise<Database> };
  serve: (name: 'root' | 'instance' | 'app') => Promise<S>;
  reach: () => InstanceReach;
  alias: (root: S) => string;
  revokedAt: () => string;
  goDown: (served: S) => Promise<void>;
  comeBack: (served: S) => Promise<void>;
}

export interface SignInWorld<S extends Served> {
  readonly root: S;
  readonly instance: S;
  readonly app: S;
  readonly rootDb: Database;
  readonly instanceDb: Database;
  readonly provider: RootProvider;
  readonly signIn: RootSignIn;
  readonly sessions: BrowserSessions;
  koalaProcess(): { sessions: BrowserSessions; signIn: RootSignIn };
  readonly instanceAuth: Auth;
  readonly rootAuth: Auth;
  readonly rootService: InstanceService;
  readonly clientKeys: IdentityKeyPair;
  readonly registrationCode: string;
  readonly revocations: AccessRevocations;
  readonly heard: readonly AccessRevoked[];
  readonly rootDown: ReadonlyArray<{ dependency: DependencyId; reason: string }>;
  heldPerson(jar: Jar): Promise<BrowserPerson | undefined>;
  heldConfirmation(jar: Jar): Promise<HeldConfirmation | undefined>;
  signedInAtRootAgo(rootJar: Jar, ms: number): Promise<void>;
  signOut(jar: Jar): Promise<Response>;
  breakRevocations(why: string | undefined): void;
  readonly alias: string;
  offset: number;
  signInAs(userId: string, at?: S, rootJar?: Jar, from?: Record<string, string>): Promise<{ instanceJar: Jar; rootJar: Jar; landed: Response }>;
  whoami(jar: Jar): Promise<Response>;
  revokedAt(): string;
  goDown(served: S): Promise<void>;
  comeBack(served: S): Promise<void>;
}

export function rootSignInWorld<S extends Served>(options: SignInWorldOptions<S>): SignInWorld<S> {
  let rootDb: Database;
  let instanceDb: Database;
  let root: S;
  let instance: S;
  let app: S;
  let provider: RootProvider;
  let signIn: RootSignIn;
  let sessions: BrowserSessions;
  let instanceAuth: Auth;
  let rootAuth: Auth;
  let rootService: InstanceService;
  let clientKeys: IdentityKeyPair;
  let registrationCode: string;
  let revocations: AccessRevocations;
  let signInAtRoot: ThroughRoot['signInAtRoot'];
  let koalaProcess: ThroughRoot['koalaProcess'];
  let offset = 0;
  const heard: AccessRevoked[] = [];
  const rootDown: Array<{ dependency: DependencyId; reason: string }> = [];
  let broken: string | undefined;

  beforeEach(async () => {
    rootDb = await options.databases.root();
    instanceDb = await options.databases.instance();
    root = await options.serve('root');
    instance = await options.serve('instance');
    app = await options.serve('app');
    offset = 0;
    heard.length = 0;
    rootDown.length = 0;
    broken = undefined;

    await rootDb.accounts.saveUser({ id: 'u1', email: 'u1@example.com', emailVerified: true, twoFactorEnabled: false, createdAt: '2026-10-29T00:00:00.000Z' });
    await rootDb.accounts.saveUser({ id: 'u2', email: 'u2@example.com', emailVerified: true, twoFactorEnabled: false, createdAt: '2026-10-29T00:00:00.000Z' });
    revocations = new AccessRevocations();
    revocations.listen(async (event) => { heard.push(event); });
    revocations.listen(async () => { if (broken) throw new Error(broken); });
    const runGrants = grantsOver(instanceDb.engine);
    revocations.listen(async (event) => { await runGrants.revokeGrantsOf(event); });
    ({ provider, rootService, signIn, sessions, instanceAuth, rootAuth, clientKeys, registrationCode, signInAtRoot, koalaProcess } = await servedThroughRoot({
      rootDb, instanceDb, root, instance, reach: options.reach(), instanceId: 'inst-u1', ownerId: 'u1', revocations,
      dependency: { failed: (dependency, err) => { rootDown.push({ dependency, reason: (err as Error).message }); return err; } },
      now: () => Date.now() + offset,
    }));
    instance.app.post('/api/sign-out', asyncRoute(async (req, res) => {
      res.json({ endSession: await instanceAuth.endSession(req) ?? null });
    }));
    instance.app.get('/api/whoami', (req, res) => {
      const signed = req as unknown as { user: { id: string; email: string }; principal: Principal };
      const { id, claims, permissions } = sessionView(signed.user, signed.principal, { holdsAccounts: false, instanceOwnerId: 'u1' });
      res.json({ id, claims, permissions });
    });

  });

  async function signInAs(userId: string, at: S = instance, given?: Jar, from: Record<string, string> = {}): Promise<{ instanceJar: Jar; rootJar: Jar; landed: Response }> {
    const rootJar = given ?? await signInAtRoot({ id: userId, email: `${userId}@example.com` });
    const { instanceJar, landed } = await signInThroughRoot(root.url, at.url, rootJar, from);
    return { instanceJar, rootJar, landed };
  }

  const whoami = (jar: Jar) => fetch(`${instance.url}/api/whoami`, { headers: { cookie: cookieOf(jar) } });

  const heldPerson = async (jar: Jar): Promise<BrowserPerson | undefined> => {
    const sid = sessionIdOf(jar);
    if (!sid) return undefined;
    return new Promise((resolve, reject) => {
      instanceDb.platform.browserSessions().get(sid, (err, held) => (err ? reject(err as Error) : resolve(held?.person)));
    });
  };

  const heldConfirmation = async (jar: Jar): Promise<HeldConfirmation | undefined> => {
    const sid = sessionIdOf(jar);
    if (!sid) return undefined;
    return new Promise((resolve, reject) => {
      instanceDb.platform.browserSessions().get(sid, (err, held) => (err ? reject(err as Error) : resolve(held?.confirmation)));
    });
  };

  const signedInAtRootAgo = async (rootJar: Jar, ms: number): Promise<void> => {
    const sid = sessionIdOf(rootJar);
    if (!sid) throw new Error('that browser holds no session at root');
    const store = rootDb.platform.browserSessions();
    const held = await new Promise<SessionData>((resolve, reject) => {
      store.get(sid, (err, found) => (err || !found?.person ? reject((err as Error | undefined) ?? new Error('root holds no one for that browser')) : resolve(found)));
    });
    await new Promise<void>((resolve, reject) => {
      store.set(sid, { ...held, person: { ...held.person, sessionAt: held.person.sessionAt - ms } }, (err) => (err ? reject(err as Error) : resolve()));
    });
  };

  const signOut = async (jar: Jar): Promise<Response> => {
    const answer = await fetch(`${instance.url}/api/sign-out`, { method: 'POST', headers: { cookie: cookieOf(jar) } });
    remember(jar, answer);
    return answer;
  };

  return {
    get root() { return root; },
    get instance() { return instance; },
    get app() { return app; },
    get rootDb() { return rootDb; },
    get instanceDb() { return instanceDb; },
    get provider() { return provider; },
    get signIn() { return signIn; },
    get sessions() { return sessions; },
    koalaProcess: () => koalaProcess(),
    get instanceAuth() { return instanceAuth; },
    get rootAuth() { return rootAuth; },
    get rootService() { return rootService; },
    get clientKeys() { return clientKeys; },
    get registrationCode() { return registrationCode; },
    get revocations() { return revocations; },
    get alias() { return options.alias(root); },
    get offset() { return offset; },
    set offset(next: number) { offset = next; },
    heard,
    rootDown,
    heldPerson,
    heldConfirmation,
    signedInAtRootAgo,
    signOut,
    breakRevocations: (why) => { broken = why; },
    signInAs,
    whoami,
    revokedAt: options.revokedAt,
    goDown: options.goDown,
    comeBack: options.comeBack,
  };
}

export function signingInThroughRoot<S extends Served>(world: SignInWorld<S>): void {
  const registering = (code: string, key: IdentityKeyPair) => fetch(`${world.root.url}/oidc/reg`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${code}` },
    body: JSON.stringify({ ...clientMetadata({ clientId: 'ignored', kind: 'instance', url: world.instance.url, key: publicJwkOf(key) }), client_id: undefined }),
  });

  it('registers the instance at root with the one-use code root gave it, keeping only the public half of the key the instance made, and refuses the code a second time', async () => {
    expect(await world.rootDb.instances.getInstances('u1')).toEqual([having({ id: 'inst-u1' })]);
    expect((await world.rootDb.instances.getInstances('u1'))[0]?.signIn).toBeUndefined();
    await world.signIn.register();
    await world.signIn.register();
    const [registered] = await world.rootDb.instances.getInstances('u1');
    expect(registered?.signIn?.jwk).toEqual(publicJwkOf(world.clientKeys));
    expect(JSON.stringify(registered)).not.toContain(String((world.clientKeys.privateKey.export({ format: 'jwk' }) as { d?: string }).d));
    const another = identityKeysFrom(generateIdentityKey());
    const again = await registering(world.registrationCode, another);
    expect(again.status).toBe(401);
    expect(await again.json()).toMatchObject({ error: 'invalid_token' });
    expect((await world.rootDb.instances.getInstances('u1'))[0]?.signIn?.jwk).toEqual(publicJwkOf(world.clientKeys));
    expect(whoCalls(await world.provider.serviceCaller(await world.signIn.serviceToken()))).toEqual({ clientId: 'inst-u1', kind: 'instance' });
  });

  const refusalOf = (err: Error & { error?: unknown }): unknown => err.error ?? err.message;

  const stillInstalling = async (): Promise<{ followed: Promise<'held'> }> => {
    const store = world.rootDb.instances;
    const [placed] = await store.getInstances('u1');
    await store.saveInstance({ ...placed!, url: '', status: 'installing', install: { id: 'install-1', machineId: 'desk', state: 'installing', at: 'x' } });
    const follow = store.followInstance.bind(store);
    const followed = new Promise<'held'>((resolve) => {
      store.followInstance = (id, on) => {
        const watching = follow(id, on);
        void watching.ready.then(() => resolve('held'));
        return watching;
      };
    });
    return { followed };
  };

  it('holds the token requests of an instance that has registered until its install tells root its address, then answers them, never calling its code used', async () => {
    const { followed } = await stillInstalling();
    await world.signIn.register();
    const again = world.signIn.register().then(() => 'registered', (err: Error) => err.message);
    expect(await Promise.race([followed, again])).toBe('held');
    await world.rootDb.instances.updateInstall('inst-u1', 'install-1', { url: world.instance.url, 'install.state': 'ready', status: 'ready' });
    expect(await again).toBe('registered');
    expect(whoCalls(await world.provider.serviceCaller(await world.signIn.serviceToken()))).toEqual({ clientId: 'inst-u1', kind: 'instance' });
  });

  it('registers an instance whose install tells root its address only after the proof in its held token request has run out', async () => {
    await world.signIn.register();
    const { followed } = await stillInstalling();
    const starting = new RootClient({ kind: 'instance', clientId: 'inst-u1', rootUrl: world.root.url, publicUrl: world.instance.url, owner: 'u1', keys: world.clientKeys, registrationCode: world.registrationCode });
    const said: string[] = [];
    starting.keepRegistering((message) => { said.push(message); }, reopening(5));
    const outcome = starting.registered.then(() => 'registered', (err: Error) => `refused for good: ${err.message}`);
    expect(await Promise.race([followed, outcome])).toBe('held');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 10 * 60_000);
      await world.rootDb.instances.updateInstall('inst-u1', 'install-1', { url: world.instance.url, 'install.state': 'ready', status: 'ready' });
      expect(await outcome).toBe('registered');
      expect(whoCalls(await world.provider.serviceCaller(await starting.serviceToken()))).toEqual({ clientId: 'inst-u1', kind: 'instance' });
    } finally {
      vi.useRealTimers();
    }
    expect(said).toEqual([]);
  });

  it('ends a held token request with a refusal once the install ends without an address, or the instance is removed', async () => {
    const { followed } = await stillInstalling();
    await world.signIn.register();
    const failing = world.signIn.serviceToken().then(() => 'answered', refusalOf);
    expect(await Promise.race([followed, failing])).toBe('held');
    await world.rootDb.instances.updateInstall('inst-u1', 'install-1', { 'install.state': 'failed', status: 'failed' });
    expect(await failing).toBe('invalid_client');
    const removal = await stillInstalling();
    const removed = world.signIn.serviceToken().then(() => 'answered', refusalOf);
    expect(await Promise.race([removal.followed, removed])).toBe('held');
    await world.rootDb.instances.deleteInstance('inst-u1');
    expect(await removed).toBe('invalid_client');
  });

  it('takes a newer code in place of an older one, and registers the key of whoever holds the newer code as the instance', async () => {
    const newer = await world.provider.registrationCode({ id: 'inst-u1', ownerId: 'u1' });
    const stale = await registering(world.registrationCode, world.clientKeys);
    expect(stale.status).toBe(401);
    const another = identityKeysFrom(generateIdentityKey());
    const taken = await registering(newer, another);
    expect(taken.status).toBe(201);
    expect(await taken.json()).toMatchObject({ client_id: 'inst-u1', koala_owner: 'u1', token_endpoint_auth_method: 'private_key_jwt' });
    expect((await world.rootDb.instances.getInstances('u1'))[0]?.signIn?.jwk).toEqual(publicJwkOf(another));
  });

  it('refuses a registration without a code root made, and one whose key is not a single Ed25519 key, without using the code up', async () => {
    expect((await registering('not-a-code', world.clientKeys)).status).toBe(401);
    const twoKeys = await fetch(`${world.root.url}/oidc/reg`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${world.registrationCode}` },
      body: JSON.stringify({ ...clientMetadata({ clientId: 'ignored', kind: 'instance', url: world.instance.url, key: publicJwkOf(world.clientKeys) }), client_id: undefined, jwks: { keys: [] } }),
    });
    expect(twoKeys.status).toBe(400);
    await world.signIn.register();
    expect((await world.rootDb.instances.getInstances('u1'))[0]?.signIn?.jwk).toEqual(publicJwkOf(world.clientKeys));
  });

  it('answers as its public address whatever name a request reached it by, so the issuer, every address it hands out and the tokens agree', async () => {
    await world.signIn.register();
    const other = world.alias;
    const discovered = await (await fetch(`${other}/oidc/.well-known/openid-configuration`)).json() as Record<string, unknown>;
    expect(discovered.issuer).toBe(`${world.root.url}/oidc`);
    for (const endpoint of ['authorization_endpoint', 'token_endpoint', 'jwks_uri', 'revocation_endpoint']) expect(String(discovered[endpoint])).toMatch(new RegExp(`^${world.root.url}/oidc/`));
    const start = await fetch(`${world.instance.url}/api/auth/oidc/start`, { redirect: 'manual' });
    const authorize = start.headers.get('location')!;
    expect(new URL(authorize).origin).toBe(world.root.url);
    const reachedElsewhere = await fetch(authorize.replace(world.root.url, other), { redirect: 'manual' });
    const next = reachedElsewhere.headers.get('location')!;
    expect(next.startsWith('/') || new URL(next).origin === world.root.url, `root sent a browser that reached it as ${other} to ${next}`).toBe(true);
    const { landed } = await world.signInAs('u1');
    expect([landed.status, landed.headers.get('location')]).toEqual([302, '/#/']);
  });

  it('takes its owner from root\'s session to their instance with the claims root issued, checked there without a call to root', async () => {
    await world.signIn.register();
    const { instanceJar, landed } = await world.signInAs('u1');
    expect([landed.status, landed.headers.get('location')]).toEqual([302, '/#/']);
    expect([...instanceJar.keys()]).toEqual([SESSION_ID_COOKIE]);
    expect(await world.heldPerson(instanceJar)).toMatchObject({ sub: 'u1', email: 'u1@example.com', claims: [{ role: 'person' }, { role: 'operator' }, { role: 'instance-owner' }] });
    const me = await world.whoami(instanceJar);
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({
      id: 'u1',
      claims: [{ role: 'person' }, { role: 'operator' }, { role: 'instance-owner' }],
      permissions: { administer: true, 'manage-accounts': false, 'see-all-work': true, 'open-platform-namespaces': true, 'change-instance-settings': true, 'manage-people': true, 'manage-own-account': false, 'set-up-again': true, use: true },
    });
    expect(await world.instanceDb.accounts.getUserById('u1')).toMatchObject({ email: 'u1@example.com', emailVerified: true });
  });

  it('refuses anyone else root has signed in, and takes no sign-in before the instance has named its key', async () => {
    const early = await world.signInAs('u1');
    expect(early.landed.status).toBeGreaterThanOrEqual(400);
    await world.signIn.register();
    const stranger = await world.signInAs('u2');
    expect([stranger.landed.status, stranger.landed.headers.get('location')]).toEqual([302, `${world.root.url}/#/projects-on?refused=1`]);
    expect(await world.heldPerson(stranger.instanceJar)).toBeUndefined();
    expect((await world.whoami(stranger.instanceJar)).status).toBe(401);
  });

  it('writes down at root which Koala was signed in to, by whom and from where, and nothing of someone it turned away', async () => {
    await world.signIn.register();
    const signedIn = async (id: string) => (await world.rootDb.accounts.securityEventsOf(id, { limit: 10 }))
      .map((event) => `${event.device} signed in to ${event.koala ? `${event.koala.instanceId} of ${event.koala.ownerId}` : 'root'}${event.newBrowser ? ', a new browser' : ''}`).sort();
    await world.signInAs('u1');
    expect(await signedIn('u1')).toEqual(['A browser on a device signed in to inst-u1 of u1', 'A browser on a device signed in to root']);
    await world.signInAs('u2');
    expect(await signedIn('u2')).toEqual(['A browser on a device signed in to root']);
    await joinedProject(world, 'u2', 'p1');
    await world.signInAs('u2');
    expect(await signedIn('u2')).toEqual(['A browser on a device signed in to inst-u1 of u1', 'A browser on a device signed in to root', 'A browser on a device signed in to root, a new browser']);
    expect((await world.rootDb.accounts.securityMails()).map((mail) => mail.to)).toEqual(['u2@example.com']);
  });

  it('writes down a sign-in to a Koala that root let through without asking, since the browser was signed in there already', async () => {
    await world.signIn.register();
    const { rootJar } = await world.signInAs('u1');
    const toKoala = async () => (await world.rootDb.accounts.securityEventsOf('u1', { limit: 10 })).filter((event) => event.koala).length;
    expect(await toKoala()).toBe(1);
    await world.signInAs('u1', world.instance, rootJar);
    expect(await toKoala()).toBe(2);
    expect(await world.rootDb.accounts.securityMails()).toEqual([]);
  });

  it('signs in someone on a project of this Koala with a claim for that project alone, and a removal from it ends their session here at once', async () => {
    await world.signIn.register();
    await world.rootDb.accounts.saveInvite({ id: 'i1', codeHash: 'h1', createdBy: 'u1', createdAt: '2026-12-18T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', email: 'u2@example.com', project: { instanceId: 'inst-u1', projectId: 'p1', name: 'Shop', role: 'collaborator' } });
    expect(await world.rootDb.accounts.joinByInvite('h1', 'u2', '2026-12-18T01:00:00.000Z')).toBe(true);
    const { instanceJar, landed } = await world.signInAs('u2');
    expect(landed.status).toBe(302);
    const me = await world.whoami(instanceJar);
    expect(await me.json()).toMatchObject({ id: 'u2', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }], permissions: having({ administer: false, 'change-instance-settings': false }) });
    expect(await world.instanceDb.accounts.getUserById('u2')).toMatchObject({ email: 'u2@example.com' });

    const member = await world.rootDb.accounts.removeShare({ instanceId: 'inst-u1', to: { kind: 'project', id: 'p1' }, personId: 'u2' });
    await world.provider.removedFrom(member!, world.revokedAt());
    await world.provider.deliverLogouts();
    expect(world.heard).toEqual([having({ personId: 'u2', because: 'removed-from-project', projectId: 'p1' })]);
    expect((await world.whoami(instanceJar)).status).toBe(401);
    expect(await world.instanceDb.accounts.getUserById('u2')).toBeFalsy();
    const again = await world.signInAs('u2');
    expect([again.landed.status, again.landed.headers.get('location')]).toEqual([302, `${world.root.url}/#/projects-on?refused=1`]);
    expect(await world.heldPerson(again.instanceJar)).toBeUndefined();
  });

  it('keeps someone here while they are on another project of this Koala, and forgets them once they are on none', async () => {
    await world.signIn.register();
    for (const [code, projectId] of [['h1', 'p1'], ['h2', 'p2']] as const) {
      await world.rootDb.accounts.saveInvite({ id: `i-${projectId}`, codeHash: code, createdBy: 'u1', createdAt: '2026-12-18T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', email: 'u2@example.com', project: { instanceId: 'inst-u1', projectId, name: projectId, role: 'collaborator' } });
      expect(await world.rootDb.accounts.joinByInvite(code, 'u2', '2026-12-18T01:00:00.000Z')).toBe(true);
    }
    await world.signInAs('u2');
    const removed = async (projectId: string) => {
      const member = await world.rootDb.accounts.removeShare({ instanceId: 'inst-u1', to: { kind: 'project', id: projectId }, personId: 'u2' });
      await world.provider.removedFrom(member!, world.revokedAt());
      await world.provider.deliverLogouts();
    };
    await removed('p1');
    expect(await world.instanceDb.accounts.getUserById('u2')).toMatchObject({ email: 'u2@example.com' });
    await removed('p2');
    expect(await world.instanceDb.accounts.getUserById('u2')).toBeFalsy();
  });

  it('gives someone on one project here, added to another, its claim on their next request once root says so, in the same session with no new sign-in', async () => {
    await world.signIn.register();
    await joinedProject(world, 'u2', 'p1');
    const { instanceJar } = await world.signInAs('u2');
    const before = (await world.heldPerson(instanceJar))!;
    await joinedProject(world, 'u2', 'p2');
    expect(await (await world.whoami(instanceJar)).json()).toMatchObject({ claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }] });

    expect(await world.sessions.renewOf('u2', world.signIn)).toEqual({ renewed: [sessionIdOf(instanceJar)], ended: [], kept: [] });

    const me = await world.whoami(instanceJar);
    expect([me.status, await me.json()]).toEqual([200, having({ id: 'u2', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }, { role: 'collaborator', project: 'p2' }] })]);
    const after = (await world.heldPerson(instanceJar))!;
    expect([after.sub, after.sessionAt, after.rootSid]).toEqual([before.sub, before.sessionAt, before.rootSid]);
    expect(after.tokens.refresh).not.toBe(before.tokens.refresh);
  });

  it('carries a person\'s role on a project in their claim: a widening reaches their session when root says so, and a narrowing ends it and revokes their run on the project, signing them back in with what is left', async () => {
    await world.signIn.register();
    await joinedProject(world, 'u2', 'p1');
    await joinedProject(world, 'u2', 'p2');
    const { instanceJar } = await world.signInAs('u2');
    await world.rootDb.accounts.setShareRole({ instanceId: 'inst-u1', to: { kind: 'project', id: 'p1' }, personId: 'u2' }, { as: 'builder', plus: ['see-env'] });
    expect(await world.sessions.renewOf('u2', world.signIn)).toEqual({ renewed: [sessionIdOf(instanceJar)], ended: [], kept: [] });
    expect(await (await world.whoami(instanceJar)).json()).toMatchObject({ claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1', as: 'builder', plus: ['see-env'] }, { role: 'collaborator', project: 'p2' }] });

    const grants = grantsOver(world.instanceDb.engine);
    const onShop = await grants.issue({ ownerId: 'u1', runId: 'run-shop', principal: { kind: 'person', id: 'u2', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1', as: 'builder' }] }, startedBy: 'person', projectId: 'p1' });
    const onBlog = await grants.issue({ ownerId: 'u1', runId: 'run-blog', principal: { kind: 'person', id: 'u2', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p2' }] }, startedBy: 'person', projectId: 'p2' });
    const narrowed = await world.rootDb.accounts.setShareRole({ instanceId: 'inst-u1', to: { kind: 'project', id: 'p1' }, personId: 'u2' }, { as: 'builder', minus: ['work'] });
    await world.provider.narrowed(narrowed!, world.revokedAt());
    await world.provider.deliverLogouts();
    expect(world.heard).toEqual([having({ personId: 'u2', because: 'role-narrowed', projectId: 'p1' })]);
    expect((await world.whoami(instanceJar)).status).toBe(401);
    expect((await world.instanceDb.engine.getRunGrant(onShop.id))?.state).toBe('revoked');
    expect((await world.instanceDb.engine.getRunGrant(onBlog.id))?.state).toBe('live');
    expect(await world.instanceDb.accounts.getUserById('u2')).toMatchObject({ email: 'u2@example.com' });

    const again = await world.signInAs('u2');
    expect(await (await world.whoami(again.instanceJar)).json()).toMatchObject({ claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1', as: 'builder', minus: ['work'] }, { role: 'collaborator', project: 'p2' }] });
  });

  it('ends the session of someone root no longer lets in here when it renews them', async () => {
    await world.signIn.register();
    await joinedProject(world, 'u2', 'p1');
    const { instanceJar } = await world.signInAs('u2');
    await world.rootDb.accounts.removeShare({ instanceId: 'inst-u1', to: { kind: 'project', id: 'p1' }, personId: 'u2' });

    expect(await world.sessions.renewOf('u2', world.signIn)).toEqual({ renewed: [], ended: [sessionIdOf(instanceJar)], kept: [] });

    expect((await world.whoami(instanceJar)).status).toBe(401);
  });

  it('keeps someone signed in when a request here renews their session with what it read before root\'s word renewed it in another process', async () => {
    await world.signIn.register();
    await joinedProject(world, 'u2', 'p1');
    const { instanceJar } = await world.signInAs('u2');
    const read = (await world.heldPerson(instanceJar))!;
    await joinedProject(world, 'u2', 'p2');
    const other = world.koalaProcess();
    expect(await other.sessions.renewOf('u2', other.signIn)).toEqual({ renewed: [sessionIdOf(instanceJar)], ended: [], kept: [] });
    const renewed = (await world.heldPerson(instanceJar))!;
    world.offset = renewed.accessExp - Date.now() + 1000;

    expect(await world.sessions.fresh(sessionIdOf(instanceJar)!, read, world.signIn)).toEqual(renewed);

    const me = await world.whoami(instanceJar);
    expect([me.status, await me.json()]).toEqual([200, having({ id: 'u2', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }, { role: 'collaborator', project: 'p2' }] })]);
  });

  it('keeps someone signed in when a request here and root\'s word in another process renew their session at the same moment', async () => {
    await world.signIn.register();
    await joinedProject(world, 'u2', 'p1');
    const { instanceJar } = await world.signInAs('u2');
    const sid = sessionIdOf(instanceJar)!;
    const read = (await world.heldPerson(instanceJar))!;
    await joinedProject(world, 'u2', 'p2');
    world.offset = read.accessExp - Date.now() + 1000;
    const other = world.koalaProcess();

    const [here, there] = await Promise.all([world.sessions.fresh(sid, read, world.signIn), other.sessions.renewOf('u2', other.signIn)]);

    expect(here).not.toBe('ended');
    expect(there.ended).toEqual([]);
    expect((await world.heldPerson(instanceJar))!.tokens.refresh).not.toBe(read.tokens.refresh);
    const me = await world.whoami(instanceJar);
    expect([me.status, await me.json()]).toEqual([200, having({ id: 'u2', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }, { role: 'collaborator', project: 'p2' }] })]);
  });

  it('forgets someone on a project here once root removes their account, and keeps the owner to their own removal', async () => {
    await world.signIn.register();
    await world.rootDb.accounts.saveInvite({ id: 'i1', codeHash: 'h1', createdBy: 'u1', createdAt: '2026-12-18T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', email: 'u2@example.com', project: { instanceId: 'inst-u1', projectId: 'p1', name: 'Shop', role: 'collaborator' } });
    expect(await world.rootDb.accounts.joinByInvite('h1', 'u2', '2026-12-18T01:00:00.000Z')).toBe(true);
    await world.signInAs('u2');
    await world.signInAs('u1');
    await world.provider.revoke({ personId: 'u2', at: world.revokedAt(), because: 'account-removed' });
    await world.provider.revoke({ personId: 'u1', at: world.revokedAt(), because: 'account-removed' });
    await world.provider.deliverLogouts();
    expect(await world.instanceDb.accounts.getUserById('u2')).toBeFalsy();
    expect(await world.instanceDb.accounts.getUserById('u1')).toBeTruthy();
  });

  it('tells a Koala someone had already left that their account was removed, and not of a sign-out that no longer concerns it', async () => {
    await world.signIn.register();
    await joinedProject(world, 'u2', 'p1');
    await world.signInAs('u2');
    const member = await world.rootDb.accounts.removeShare({ instanceId: 'inst-u1', to: { kind: 'project', id: 'p1' }, personId: 'u2' });
    await world.provider.removedFrom(member!, world.revokedAt());
    await world.provider.deliverLogouts();
    await world.rootDb.instances.oidcForgetAccount('u2');
    expect(world.heard).toEqual([having({ personId: 'u2', because: 'removed-from-project' })]);

    await world.provider.revoke({ personId: 'u2', at: world.revokedAt(), because: 'signed-out-everywhere' });
    await world.provider.deliverLogouts();
    expect(world.heard).toHaveLength(1);

    await world.provider.revoke({ personId: 'u2', at: world.revokedAt(), because: 'account-removed' });
    await world.provider.deliverLogouts();
    expect(world.heard).toEqual([having({ because: 'removed-from-project' }), having({ personId: 'u2', because: 'account-removed' })]);
  });

  it('signs in someone who took an email another person had here, whose record keeps it as a former one until root says their new one', async () => {
    await world.signIn.register();
    await joinedProject(world, 'u2', 'p1');
    const owner = await world.signInAs('u1');
    const renamed = async (id: string, email: string): Promise<void> => world.rootDb.accounts.saveUser({ ...(await world.rootDb.accounts.getUserById(id))!, email });
    await renamed('u1', 'moved@example.com');
    await renamed('u2', 'u1@example.com');

    const taker = await world.signInAs('u2');

    expect(taker.landed.status).toBe(302);
    expect((await world.whoami(taker.instanceJar)).status).toBe(200);
    expect(await world.instanceDb.accounts.getUserById('u2')).toMatchObject({ email: 'u1@example.com' });
    expect(await world.instanceDb.accounts.getUserById('u1')).toMatchObject({ email: '', formerEmails: ['u1@example.com'], everyEmailKept: true });

    expect(await world.sessions.renewOf('u1', world.signIn)).toEqual({ renewed: [sessionIdOf(owner.instanceJar)], ended: [], kept: [] });
    expect(await world.instanceDb.accounts.getUserById('u1')).toMatchObject({ email: 'moved@example.com', formerEmails: ['u1@example.com'], everyEmailKept: true });
  });

  it('renews the tokens it holds through root once they run out, as the same session, and the session ends once root has revoked it', async () => {
    await world.signIn.register();
    const { instanceJar } = await world.signInAs('u1');
    const before = (await world.heldPerson(instanceJar))!;
    world.offset = before.accessExp - Date.now() + 1000;
    const renewed = await world.whoami(instanceJar);
    expect(renewed.status).toBe(200);
    remember(instanceJar, renewed);
    const after = (await world.heldPerson(instanceJar))!;
    expect(after.accessExp).toBeGreaterThan(before.accessExp);
    expect(after.tokens.refresh).not.toBe(before.tokens.refresh);
    expect([after.sub, after.sessionAt]).toEqual([before.sub, before.sessionAt]);

    await world.provider.revoke({ personId: 'u1', at: world.revokedAt(), because: 'signed-out-everywhere' });
    await world.provider.deliverLogouts();
    expect(world.heard).toEqual([having({ personId: 'u1', because: 'signed-out-everywhere' })]);
    expect(await world.rootDb.instances.pendingLogouts()).toEqual([]);
    expect(await world.heldPerson(instanceJar)).toBeUndefined();
    expect((await world.whoami(instanceJar)).status).toBe(401);
  });

  it('keeps a signed-in browser on its last claims while root cannot be reached, says root is down, and lets root decide once it answers', async () => {
    await world.signIn.register();
    const { instanceJar } = await world.signInAs('u1');
    const before = (await world.heldPerson(instanceJar))!;
    world.offset = before.accessExp - Date.now() + 1000;
    await world.goDown(world.root);
    const meanwhile = await world.whoami(instanceJar);
    expect(meanwhile.status).toBe(200);
    expect(await meanwhile.json()).toMatchObject({ id: 'u1', claims: before.claims });
    expect(world.rootDown).toEqual([having({ dependency: 'root' })]);
    expect((await world.heldPerson(instanceJar))!.accessExp).toBe(before.accessExp);
    await world.comeBack(world.root);
    await world.rootDb.instances.oidcForgetAccount('u1');
    expect((await world.whoami(instanceJar)).status).toBe(401);
    expect(await world.heldPerson(instanceJar)).toBeUndefined();
  });

  it('keeps a revocation root could not deliver and delivers it once the instance answers', async () => {
    await world.signIn.register();
    const { instanceJar } = await world.signInAs('u1');
    await world.goDown(world.instance);
    await world.provider.revoke({ personId: 'u1', at: world.revokedAt(), because: 'account-removed' });
    await world.provider.deliverLogouts();
    const [waiting] = await world.rootDb.instances.pendingLogouts();
    expect(waiting).toMatchObject({ clientId: 'inst-u1', subject: 'u1', why: 'account-removed', attempts: 1 });
    await world.comeBack(world.instance);
    await world.provider.deliverLogouts();
    expect(await world.rootDb.instances.pendingLogouts()).toEqual([]);
    expect((await world.whoami(instanceJar)).status).toBe(401);
  });
}

export function sessionsThroughRoot<S extends Served>(world: SignInWorld<S>): void {
  it('gives the instance a short-lived service token root takes in place of its long-lived credential', async () => {
    world.signIn.keepRegistering(() => undefined);
    const asked = Date.now();
    const token = await world.signIn.serviceToken();
    const caller = await world.provider.serviceCaller(token);
    expect(whoCalls(caller)).toEqual({ clientId: 'inst-u1', kind: 'instance' });
    expect(caller!.until).toBeGreaterThan(asked);
    expect(caller!.until).toBeLessThanOrEqual(Date.now() + SERVICE_TOKEN_SECONDS * 1000 + 1000);
    expect(await world.rootService.ownerOf('inst-u1', token)).toEqual({ ok: true, value: { ownerId: 'u1' } });
    expect(await world.rootService.ownerOf('inst-other', token)).toMatchObject({ ok: false });
    expect(await world.rootService.ownerOf('inst-u1', 'not-a-token')).toMatchObject({ ok: false, status: 401 });
    expect(await world.rootService.ownerOf('inst-u1', world.registrationCode)).toMatchObject({ ok: false, status: 401 });
    expect(await world.signIn.serviceToken()).toBe(token);
  });

  it('takes no one from no cookie, or from a cookie it never made', async () => {
    await world.signIn.register();
    expect((await world.whoami(new Map())).status).toBe(401);
    expect((await world.whoami(new Map([[SESSION_ID_COOKIE, 's%3Anever-made.signature']]))).status).toBe(401);
  });

  const signedInAgainAt = async (instanceJar: Jar, rootJar: Jar, password: string): Promise<{ asked: URL; back: Response }> => {
    const started = await fetch(`${world.instance.url}/api/auth/oidc/start?confirm=1&next=${encodeURIComponent('/home')}`, { redirect: 'manual', headers: { cookie: cookieOf(instanceJar) } });
    remember(instanceJar, started);
    expect(started.status, await started.clone().text()).toBe(302);
    const atRoot = async (url: URL, body?: unknown): Promise<Response> => {
      const answer = await fetch(url, {
        method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
        headers: { cookie: cookieOf(rootJar), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      remember(rootJar, answer);
      return answer;
    };
    const onward = async (from: URL): Promise<URL> => {
      let next = from;
      while (next.origin === new URL(world.root.url).origin && !next.searchParams.has('resume')) {
        const hop = await atRoot(next);
        expect([302, 303], `root stopped at ${next.pathname} with ${hop.status}: ${(await hop.clone().text()).slice(0, 300)}`).toContain(hop.status);
        next = new URL(hop.headers.get('location')!, next);
      }
      return next;
    };
    const asked = await onward(new URL(started.headers.get('location')!));
    if (asked.origin !== new URL(world.root.url).origin) return { asked, back: await fetch(asked, { redirect: 'manual', headers: { cookie: cookieOf(instanceJar) } }) };
    const proved = await atRoot(new URL(`${asked.searchParams.get('resume')}/login`, world.root.url), { email: 'u1@example.com', password });
    expect(proved.status, await proved.clone().text()).toBe(200);
    const callback = await onward(new URL(((await proved.json()) as { next: string }).next, world.root.url));
    const back = await fetch(callback, { redirect: 'manual', headers: { cookie: cookieOf(instanceJar) } });
    remember(instanceJar, back);
    return { asked, back };
  };

  it('signs its owner in again to confirm a risky action: root asks even with its own session live, and the session holds a proof that counts five minutes', async () => {
    await world.signIn.register();
    const { instanceJar, rootJar } = await world.signInAs('u1');
    await world.signedInAtRootAgo(rootJar, 60_000);
    const id = sessionIdOf(instanceJar);
    expect(await world.heldConfirmation(instanceJar)).toBeUndefined();
    const started = await fetch(`${world.instance.url}/api/auth/oidc/start?confirm=1`, { redirect: 'manual', headers: { cookie: cookieOf(instanceJar) } });
    const authorize = new URL(started.headers.get('location')!);
    expect(authorize.searchParams.get('max_age')).toBe(String(CONFIRMING_MAX_AGE));
    expect(authorize.searchParams.get('prompt')).toBe('login');
    const { asked, back } = await signedInAgainAt(instanceJar, rootJar, SIGN_IN_PASSWORD);
    expect(asked.origin).toBe(new URL(world.root.url).origin);
    expect(asked.searchParams.get('again')).toBe('1');
    expect([back.status, back.headers.get('location')]).toEqual([302, '/#/home']);
    expect(sessionIdOf(instanceJar)).toBe(id);
    const held = await world.heldConfirmation(instanceJar);
    expect(held?.until).toBeGreaterThan(Date.now() + 4 * 60_000);
    expect(held?.until).toBeLessThanOrEqual(Date.now() + 5 * 60_000);
    expect((await world.whoami(instanceJar)).status).toBe(200);
  });

  it('holds no proof from a plain sign-in, nor from one made before the confirmation started, and starts none for a browser not signed in', async () => {
    await world.signIn.register();
    const { instanceJar, rootJar } = await world.signInAs('u1');
    expect(await world.heldConfirmation(instanceJar)).toBeUndefined();
    const nobody = await fetch(`${world.instance.url}/api/auth/oidc/start?confirm=1`, { redirect: 'manual' });
    expect(nobody.status).toBe(401);
    expect(await nobody.json()).toEqual({ error: 'Sign in first; a fresh sign-in confirms only for the person signed in here' });
    world.offset = 60_000;
    const { back } = await signedInAgainAt(instanceJar, rootJar, SIGN_IN_PASSWORD);
    expect(back.status).toBe(401);
    expect(await back.text()).toMatch(/that sign-in was made before this confirmation started; sign in again/);
    expect(await world.heldConfirmation(instanceJar)).toBeUndefined();
    world.offset = 0;
    expect((await world.whoami(instanceJar)).status).toBe(200);
  });

  it('makes each sign-in a session of its own, kept under the same id through every renewal', async () => {
    await world.signIn.register();
    const first = (await world.signInAs('u1')).instanceJar;
    const second = (await world.signInAs('u1')).instanceJar;
    expect(sessionIdOf(second)).not.toBe(sessionIdOf(first));
    const held = (await world.heldPerson(first))!;
    const id = sessionIdOf(first);
    world.offset = held.accessExp - Date.now() + 1000;
    const renewed = await world.whoami(first);
    remember(first, renewed);
    expect(renewed.status).toBe(200);
    expect(sessionIdOf(first)).toBe(id);
    expect((await world.heldPerson(first))!.accessExp).toBeGreaterThan(held.accessExp);
  });

  it('lists the person\'s own sessions with the address the instance\'s edge named for each, the browser it was and when, the asking one first, and says when an older one recorded none', async () => {
    await world.signIn.register();
    world.instance.app.set('trust proxy', 1);
    const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
    const chrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
    await world.signInAs('u1', world.instance, undefined, { 'x-forwarded-for': '192.0.2.8', 'user-agent': chrome });
    const asking = (await world.signInAs('u1', world.instance, undefined, { 'x-forwarded-for': '198.51.100.66, 203.0.113.4', 'user-agent': firefox })).instanceJar;
    const stored = (id: string, sub: string, extra: Record<string, unknown>) => new Promise<void>((resolve, reject) => {
      world.instanceDb.platform.browserSessions().set(id, { cookie: { originalMaxAge: 60_000, expires: new Date(Date.now() + 60_000) }, person: { sub, email: `${sub}@example.com`, claims: [{ role: 'person' }], sessionAt: 1, accessExp: 2, rootSid: `root-${id}`, tokens: { access: 'a', refresh: 'r', id: 'i' } }, ...extra } as never, (err) => (err ? reject(err as Error) : resolve()));
    });
    await stored('before-addresses', 'u1', {});
    await stored('someone-else', 'u2', { signedInFrom: { address: '192.0.2.99', device: 'Safari on Mac', at: Date.now() } });

    const listed = await fetch(`${world.instance.url}/api/auth/sessions`, { headers: { cookie: cookieOf(asking) } });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ sessions: [
      { current: true, address: '203.0.113.4', device: 'Firefox on Linux', signedInAt: anyTime },
      { current: false, address: '192.0.2.8', device: 'Chrome on Mac', signedInAt: anyTime },
      { current: false, address: null, device: null, signedInAt: null },
    ] });
    expect((await fetch(`${world.instance.url}/api/auth/sessions`)).status).toBe(401);
  });

  it('ends a session signed out of on the instance at once, hands its refresh token back to root and sends the browser to end root\'s session too', async () => {
    await world.signIn.register();
    const { instanceJar } = await world.signInAs('u1');
    const kept = (await world.signInAs('u1')).instanceJar;
    const held = (await world.heldPerson(instanceJar))!;
    const signedOut = await world.signOut(instanceJar);
    const { endSession } = await signedOut.json() as { endSession: string };
    expect((await world.whoami(instanceJar)).status).toBe(401);
    expect(await world.heldPerson(instanceJar)).toBeUndefined();
    expect((await world.whoami(kept)).status).toBe(200);
    const ending = new URL(endSession);
    expect(`${ending.origin}${ending.pathname}`).toBe(`${world.root.url}/oidc/session/end`);
    expect(ending.searchParams.get('post_logout_redirect_uri')).toBe(`${world.instance.url}/`);
    expect(ending.searchParams.get('id_token_hint')).toBeTruthy();
    world.offset = held.accessExp - Date.now() + 1000;
    expect(await world.signIn.renew(held)).toBe('ended');
  });

  it('ends root\'s session in that browser once the person confirms, and root\'s logout ends every session here that came from it', async () => {
    await world.signIn.register();
    const { instanceJar, rootJar } = await world.signInAs('u1');
    const again = (await world.signInAs('u1', world.instance, rootJar)).instanceJar;
    const elsewhere = (await world.signInAs('u1')).instanceJar;
    const { endSession } = await (await world.signOut(instanceJar)).json() as { endSession: string };
    const asked = await fetch(endSession, { headers: { cookie: cookieOf(rootJar) }, redirect: 'manual' });
    remember(rootJar, asked);
    const page = await asked.text();
    const action = /<form[^>]*action="([^"]+)"/.exec(page)?.[1];
    const xsrf = /name="xsrf" value="([^"]+)"/.exec(page)?.[1];
    expect([asked.status, Boolean(action), Boolean(xsrf)]).toEqual([200, true, true]);
    const confirmed = await fetch(new URL(action!.replace(/&amp;/g, '&'), world.root.url), {
      method: 'POST', redirect: 'manual', headers: { cookie: cookieOf(rootJar), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ xsrf: xsrf!, logout: 'yes' }),
    });
    expect([confirmed.status, confirmed.headers.get('location')]).toEqual([303, `${world.instance.url}/`]);
    expect((await world.whoami(again)).status).toBe(401);
    expect((await world.whoami(elsewhere)).status).toBe(200);
  });

}

export async function logoutKeptFromAPrivateAddress<S extends Served>(world: SignInWorld<S>, reach: InstanceReach): Promise<void> {
  await world.signIn.register();
  const { instanceJar } = await world.signInAs('u1');
  const strict = new RootProvider({ issuer: `${world.root.url}/oidc`, signing: rootSigning, cookieKey: 'cookie-key-for-the-round-trip', proxied: false, reach, web: rootWebFor(world.root.url), dataKey: 'a'.repeat(64), machineTokens: unwatchedMachineTokens, signIns: unwatchedSignIns }, world.rootDb);
  await strict.revoke({ personId: 'u1', at: world.revokedAt(), because: 'signed-out-everywhere' });
  await strict.deliverLogouts();
  const [waiting] = await world.rootDb.instances.pendingLogouts();
  expect(waiting).toMatchObject({ clientId: 'inst-u1', attempts: 1, lastError: matching(/Koala does not reach that from here: 127\.0\.0\.1 is a private, loopback, mesh or reserved address/) });
  expect(world.heard).toEqual([]);
  expect((await world.whoami(instanceJar)).status).toBe(200);
}

export async function joinedProject<S extends Served>(world: SignInWorld<S>, personId: string, projectId: string): Promise<void> {
  await world.rootDb.accounts.saveInvite({ id: `i-${personId}-${projectId}`, codeHash: `h-${personId}-${projectId}`, createdBy: 'u1', createdAt: '2026-12-18T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', email: `${personId}@example.com`, project: { instanceId: 'inst-u1', projectId, name: projectId, role: 'collaborator' } });
  expect(await world.rootDb.accounts.joinByInvite(`h-${personId}-${projectId}`, personId, '2026-12-18T01:00:00.000Z')).toBe(true);
}

export async function sharedApp<S extends Served>(world: SignInWorld<S>, personId: string, app: string, as: string): Promise<void> {
  await world.rootDb.accounts.saveInvite({ id: `i-${personId}-${app}`, codeHash: `h-${personId}-${app}`, createdBy: 'u1', createdAt: '2026-12-18T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', email: `${personId}@example.com`, app: { instanceId: 'inst-u1', app, name: app, as } });
  expect(await world.rootDb.accounts.joinByInvite(`h-${personId}-${app}`, personId, '2026-12-18T01:00:00.000Z')).toBe(true);
}

export function appSignInThroughRoot<S extends Served>(world: SignInWorld<S>): void {
  const appAt = 'https://shop.apps.test';
  const callback = `${appAt}/auth_oauth/signin`;
  const appClient = (deploymentId: string, projectId?: string) => world.provider.createAppClient({
    instanceId: 'inst-u1', ownerId: 'u1', deploymentId, kind: 'app-sso', name: deploymentId, appType: 'odoo', authMethod: 'client_secret_basic', redirectUris: [callback], ...(projectId ? { projectId } : {}),
  });

  const basicOf = (client: { clientId: string; clientSecret: string }) => `Basic ${Buffer.from(`${client.clientId}:${client.clientSecret}`).toString('base64')}`;

  const refreshed = async (client: { clientId: string; clientSecret: string }, refreshToken: string): Promise<{ status: number; error?: string }> => {
    const answer = await fetch(`${world.root.url}/oidc/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicOf(client) },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    });
    const body = await answer.json() as { error?: string };
    return { status: answer.status, ...(body.error ? { error: body.error } : {}) };
  };

  const idTokenFor = async (client: { clientId: string; clientSecret: string; redirectUris?: string[] | undefined }, rootJar: Jar): Promise<{ idToken: string; refreshToken: string } | { refused: string }> => {
    const verifier = randomBytes(32).toString('base64url');
    const returnTo = client.redirectUris?.[0] ?? callback;
    const asked = new URL(`${world.root.url}/oidc/auth`);
    for (const [name, value] of Object.entries({
      client_id: client.clientId, response_type: 'code', scope: 'openid profile email', redirect_uri: returnTo, state: 'st', nonce: 'nc',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    })) asked.searchParams.set(name, value);
    let next = asked;
    while (next.origin !== new URL(returnTo).origin) {
      const answer = await fetch(next, { redirect: 'manual', headers: { cookie: cookieOf(rootJar) } });
      remember(rootJar, answer);
      const location = answer.headers.get('location');
      if (!location) throw new Error(`root answered ${answer.status} with no way on: ${await answer.text()}`);
      next = new URL(location, next);
    }
    const refused = next.searchParams.get('error_description');
    if (refused) return { refused };
    const tokens = await fetch(`${world.root.url}/oidc/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicOf(client) },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: next.searchParams.get('code') ?? '', redirect_uri: returnTo, code_verifier: verifier }),
    });
    if (!tokens.ok) throw new Error(`root gave the app no tokens (${tokens.status}): ${await tokens.text()}`);
    const { id_token: idToken, refresh_token: refreshToken } = await tokens.json() as { id_token: string; refresh_token?: string };
    if (!refreshToken) throw new Error('root gave the app no refresh token');
    return { idToken, refreshToken };
  };

  const signedInTo = async (client: { clientId: string; clientSecret: string; redirectUris?: string[] | undefined }, rootJar: Jar): Promise<string> => {
    const got = await idTokenFor(client, rootJar);
    if (!('refreshToken' in got)) throw new Error(`they could not sign in to the app: ${got.refused}`);
    expect(await refreshed(client, got.refreshToken)).toEqual({ status: 200 });
    return (await idTokenFor(client, rootJar) as { refreshToken: string }).refreshToken;
  };

  const signInToApp = async (client: { clientId: string; clientSecret: string; redirectUris?: string[] | undefined }, rootJar: Jar): Promise<{ claims: Record<string, unknown> } | { refused: string }> => {
    const got = await idTokenFor(client, rootJar);
    return 'idToken' in got ? { claims: decodeJwt(got.idToken) } : got;
  };

  const hearingLogouts = async (deploymentId: string, projectId?: string) => {
    const path = `/oauth/backchannel-logout/${deploymentId}`;
    const heard: Array<Record<string, unknown>> = [];
    const answering = { status: 200 };
    const client = await world.provider.createAppClient({
      instanceId: 'inst-u1', ownerId: 'u1', deploymentId, kind: 'app-sso', name: `${deploymentId} app`, appType: 'odoo', authMethod: 'client_secret_basic',
      redirectUris: [`${world.app.url}/auth/${deploymentId}`], backchannelLogoutUri: `${world.app.url}${path}`, ...(projectId ? { projectId } : {}),
    });
    world.app.app.post(path, express.urlencoded({ extended: false }), asyncRoute(async (req, res) => {
      if (answering.status !== 200) return void res.sendStatus(answering.status);
      try {
        const { payload, protectedHeader } = await jwtVerify(String((req.body as { logout_token?: unknown }).logout_token), createRemoteJWKSet(new URL(`${world.root.url}/oidc/jwks`)), {
          issuer: `${world.root.url}/oidc`, audience: client.clientId, typ: 'logout+jwt', requiredClaims: ['iat', 'jti', 'events'],
        });
        heard.push({ ...payload, alg: protectedHeader.alg });
        res.sendStatus(200);
      } catch (err) {
        heard.push({ refused: (err as Error).message });
        res.sendStatus(400);
      }
    }));
    return { client, heard, answering };
  };

  const loggedOut = (sub: string): unknown => having({ sub, events: { [LOGOUT_EVENT]: {} } });

  it('signs someone on a project in to its app as themselves with the app\'s admin role, and their Koala lets them through to it', async () => {
    await world.signIn.register();
    const shop = await appClient('dep-shop', 'p1');
    await joinedProject(world, 'u2', 'p1');
    const { instanceJar, rootJar } = await world.signInAs('u2');
    expect(await signInToApp(shop, rootJar)).toEqual({ claims: having({ sub: 'u2', email: 'u2@example.com', koala_role: 'admin' }) });
    expect((await world.rootDb.accounts.securityEventsOf('u2', { limit: 10 })).map((event) => event.koala?.app).filter((app) => app)).toEqual(['dep-shop']);
    expect(await (await world.whoami(instanceJar)).json()).toMatchObject({ claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }, { role: 'app', app: 'dep-shop', as: 'admin' }] });
  });

  it('gives someone signed in here before their project had its app the app\'s claim once root says so, in the same session with no new sign-in', async () => {
    await world.signIn.register();
    await joinedProject(world, 'u2', 'p1');
    const { instanceJar } = await world.signInAs('u2');
    expect(await (await world.whoami(instanceJar)).json()).toMatchObject({ claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }] });
    await appClient('dep-shop', 'p1');

    expect(await world.sessions.renewOf('u2', world.signIn)).toEqual({ renewed: [sessionIdOf(instanceJar)], ended: [], kept: [] });

    expect(await (await world.whoami(instanceJar)).json()).toMatchObject({ claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }, { role: 'app', app: 'dep-shop', as: 'admin' }] });
  });

  it('signs the app\'s owner in as its admin, and refuses someone the app is not shared with', async () => {
    await world.signIn.register();
    const shop = await appClient('dep-shop', 'p1');
    const blog = await appClient('dep-blog');
    const owner = await world.signInAs('u1');
    expect(await signInToApp(shop, owner.rootJar)).toEqual({ claims: having({ sub: 'u1', koala_role: 'admin' }) });
    expect(await signInToApp(blog, owner.rootJar)).toEqual({ claims: having({ sub: 'u1', koala_role: 'admin' }) });
    await joinedProject(world, 'u2', 'p2');
    const { rootJar } = await world.signInAs('u2');
    expect(await signInToApp(shop, rootJar)).toEqual({ refused: 'this app is not shared with you' });
    expect(await signInToApp(blog, rootJar)).toEqual({ refused: 'this app is not shared with you' });
  });

  it('stops signing someone in to a project\'s app once they are removed from the project', async () => {
    await world.signIn.register();
    const shop = await appClient('dep-shop', 'p1');
    await joinedProject(world, 'u2', 'p1');
    await joinedProject(world, 'u2', 'p2');
    const { rootJar } = await world.signInAs('u2');
    expect(await signInToApp(shop, rootJar)).toEqual({ claims: having({ sub: 'u2' }) });
    const member = await world.rootDb.accounts.removeShare({ instanceId: 'inst-u1', to: { kind: 'project', id: 'p1' }, personId: 'u2' });
    await world.provider.removedFrom(member!, world.revokedAt());
    expect(await signInToApp(shop, rootJar)).toEqual({ refused: 'this app is not shared with you' });
  });

  it('signs someone an app is shared with on its own in to it with the role they were given, lets them into this Koala for that app alone, sends them from the Koala itself to root\'s launcher, and refuses them another app', async () => {
    await world.signIn.register();
    const books = await appClient('dep-books');
    const shop = await appClient('dep-shop', 'p1');
    await sharedApp(world, 'u2', 'dep-books', 'user');
    const { instanceJar, rootJar, landed } = await world.signInAs('u2');
    expect([landed.status, landed.headers.get('location')]).toEqual([302, `${world.root.url}/#/projects-on`]);
    expect(await (await world.whoami(instanceJar)).json()).toMatchObject({ claims: [{ role: 'person' }, { role: 'app', app: 'dep-books', as: 'user' }] });
    expect(await signInToApp(books, rootJar)).toEqual({ claims: having({ sub: 'u2', email: 'u2@example.com', koala_role: 'user' }) });
    expect(await signInToApp(shop, rootJar)).toEqual({ refused: 'this app is not shared with you' });
  });

  it('signs someone on a project in to its app with the role the owner gave them there, in place of the admin role the project gives', async () => {
    await world.signIn.register();
    const shop = await appClient('dep-shop', 'p1');
    await joinedProject(world, 'u2', 'p1');
    await sharedApp(world, 'u2', 'dep-shop', 'user');
    const { instanceJar, rootJar } = await world.signInAs('u2');
    expect(await signInToApp(shop, rootJar)).toEqual({ claims: having({ sub: 'u2', koala_role: 'user' }) });
    expect(await (await world.whoami(instanceJar)).json()).toMatchObject({ claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }, { role: 'app', app: 'dep-shop', as: 'user' }] });
  });

  it('ends at once the session here of someone an app is no longer shared with, forgets them when it was all they had here, and signs them in to it no more', async () => {
    await world.signIn.register();
    const books = await appClient('dep-books');
    await sharedApp(world, 'u2', 'dep-books', 'user');
    const { instanceJar, rootJar } = await world.signInAs('u2');
    expect((await world.whoami(instanceJar)).status).toBe(200);
    const share = await world.rootDb.accounts.removeShare({ instanceId: 'inst-u1', to: { kind: 'app', id: 'dep-books' }, personId: 'u2' });
    await world.provider.removedFrom(share!, world.revokedAt());
    await world.provider.deliverLogouts();
    expect(world.heard).toEqual([having({ personId: 'u2', because: 'removed-from-app', appId: 'dep-books' })]);
    expect((await world.whoami(instanceJar)).status).toBe(401);
    expect(await world.instanceDb.accounts.getUserById('u2')).toBeFalsy();
    expect(await signInToApp(books, rootJar)).toEqual({ refused: 'this app is not shared with you' });
  });

  it('signs someone out of an app that hears back-channel logout once it is no longer shared with them, with a logout token the app checks by root\'s keys alone, and sends nothing to an app that does not hear one', async () => {
    await world.signIn.register();
    const chat = await hearingLogouts('dep-chat');
    await appClient('dep-books');
    await sharedApp(world, 'u2', 'dep-chat', 'user');
    await sharedApp(world, 'u2', 'dep-books', 'user');
    const { rootJar } = await world.signInAs('u2');
    const signedIn = await idTokenFor(chat.client, rootJar);
    if (!('idToken' in signedIn)) throw new Error(`u2 could not sign in to the app: ${signedIn.refused}`);

    const books = await world.rootDb.accounts.removeShare({ instanceId: 'inst-u1', to: { kind: 'app', id: 'dep-books' }, personId: 'u2' });
    await world.provider.removedFrom(books!, world.revokedAt());
    expect((await world.rootDb.instances.pendingLogouts()).map((waiting) => waiting.clientId)).toEqual(['inst-u1']);
    await world.provider.deliverLogouts();

    const share = await world.rootDb.accounts.removeShare({ instanceId: 'inst-u1', to: { kind: 'app', id: 'dep-chat' }, personId: 'u2' });
    await world.provider.removedFrom(share!, world.revokedAt());
    expect((await world.rootDb.instances.pendingLogouts()).map((waiting) => waiting.clientId).sort()).toEqual([chat.client.clientId, 'inst-u1'].sort());
    await world.provider.deliverLogouts();
    expect(chat.heard).toEqual([having({ sub: 'u2', aud: chat.client.clientId, events: { [LOGOUT_EVENT]: {} }, alg: decodeProtectedHeader(signedIn.idToken).alg })]);
    expect(chat.heard[0]).not.toHaveProperty('nonce');
    expect(world.heard).toEqual([having({ because: 'removed-from-app', appId: 'dep-books' }), having({ personId: 'u2', because: 'removed-from-app', appId: 'dep-chat' })]);
    expect(await world.rootDb.instances.pendingLogouts()).toEqual([]);
  });

  it('signs someone out of the app and out of this Koala when the owner lowers their role there, and signs them back in with the lower role', async () => {
    await world.signIn.register();
    const chat = await hearingLogouts('dep-chat');
    await sharedApp(world, 'u2', 'dep-chat', 'admin');
    const { instanceJar, rootJar } = await world.signInAs('u2');
    expect(await signInToApp(chat.client, rootJar)).toEqual({ claims: having({ sub: 'u2', koala_role: 'admin' }) });

    const lowered = await world.rootDb.accounts.setShareRole({ instanceId: 'inst-u1', to: { kind: 'app', id: 'dep-chat' }, personId: 'u2' }, { as: 'user' });
    await world.provider.narrowed(lowered!, world.revokedAt());
    await world.provider.deliverLogouts();
    expect(world.heard).toEqual([having({ personId: 'u2', because: 'app-role-lowered', appId: 'dep-chat' })]);
    expect(chat.heard).toEqual([loggedOut('u2')]);
    expect((await world.whoami(instanceJar)).status).toBe(401);
    expect(await world.instanceDb.accounts.getUserById('u2')).toMatchObject({ email: 'u2@example.com' });

    expect(await signInToApp(chat.client, rootJar)).toEqual({ claims: having({ sub: 'u2', koala_role: 'user' }) });
    const again = await world.signInAs('u2', world.instance, rootJar);
    expect(await (await world.whoami(again.instanceJar)).json()).toMatchObject({ claims: [{ role: 'person' }, { role: 'app', app: 'dep-chat', as: 'user' }] });
  });

  it('signs someone out of the apps they signed in to when they sign out everywhere, and out of a project\'s apps when removed from it, but not one shared with them on its own', async () => {
    await world.signIn.register();
    const shop = await hearingLogouts('dep-shop', 'p1');
    const blog = await hearingLogouts('dep-blog', 'p1');
    await joinedProject(world, 'u2', 'p1');
    await sharedApp(world, 'u2', 'dep-blog', 'user');
    const { rootJar } = await world.signInAs('u2');
    expect(await signInToApp(shop.client, rootJar)).toEqual({ claims: having({ sub: 'u2' }) });

    await world.provider.revoke({ personId: 'u2', at: world.revokedAt(), because: 'signed-out-everywhere' });
    await world.provider.deliverLogouts();
    expect(shop.heard).toEqual([loggedOut('u2')]);
    expect(blog.heard).toEqual([]);

    const member = await world.rootDb.accounts.removeShare({ instanceId: 'inst-u1', to: { kind: 'project', id: 'p1' }, personId: 'u2' });
    await world.provider.removedFrom(member!, world.revokedAt());
    await world.provider.deliverLogouts();
    expect(shop.heard).toEqual([loggedOut('u2'), loggedOut('u2')]);
    expect(blog.heard).toEqual([]);
  });

  it('forgets at once what an app holds to renew someone\'s sign-in when they are removed from its project, but not an app still shared with them on its own', async () => {
    await world.signIn.register();
    const shop = await appClient('dep-shop', 'p1');
    const blog = await appClient('dep-blog', 'p1');
    await joinedProject(world, 'u2', 'p1');
    await sharedApp(world, 'u2', 'dep-blog', 'user');
    const { rootJar } = await world.signInAs('u2');
    const atShop = await signedInTo(shop, rootJar);
    const atBlog = await signedInTo(blog, rootJar);

    const member = await world.rootDb.accounts.removeShare({ instanceId: 'inst-u1', to: { kind: 'project', id: 'p1' }, personId: 'u2' });
    await world.provider.removedFrom(member!, world.revokedAt());
    expect(await refreshed(shop, atShop)).toEqual({ status: 400, error: 'invalid_grant' });
    expect(await refreshed(blog, atBlog)).toEqual({ status: 200 });
  });

  it('forgets at once what an app holds to renew someone\'s sign-in when it is no longer shared with them, or their role on it is lowered', async () => {
    await world.signIn.register();
    const books = await appClient('dep-books');
    const chat = await appClient('dep-chat');
    await sharedApp(world, 'u2', 'dep-books', 'user');
    await sharedApp(world, 'u2', 'dep-chat', 'admin');
    const { rootJar } = await world.signInAs('u2');
    const atBooks = await signedInTo(books, rootJar);
    const atChat = await signedInTo(chat, rootJar);

    const lowered = await world.rootDb.accounts.setShareRole({ instanceId: 'inst-u1', to: { kind: 'app', id: 'dep-chat' }, personId: 'u2' }, { as: 'user' });
    await world.provider.narrowed(lowered!, world.revokedAt());
    expect(await refreshed(chat, atChat)).toEqual({ status: 400, error: 'invalid_grant' });
    expect(await refreshed(books, atBooks)).toEqual({ status: 200 });

    const atBooksNow = await signedInTo(books, rootJar);
    const share = await world.rootDb.accounts.removeShare({ instanceId: 'inst-u1', to: { kind: 'app', id: 'dep-books' }, personId: 'u2' });
    await world.provider.removedFrom(share!, world.revokedAt());
    expect(await refreshed(books, atBooksNow)).toEqual({ status: 400, error: 'invalid_grant' });
  });

  it('forgets at once what every app holds to renew someone\'s sign-in when they sign out everywhere', async () => {
    await world.signIn.register();
    const books = await appClient('dep-books');
    await sharedApp(world, 'u2', 'dep-books', 'user');
    const { rootJar } = await world.signInAs('u2');
    const atBooks = await signedInTo(books, rootJar);
    await world.provider.revoke({ personId: 'u2', at: world.revokedAt(), because: 'signed-out-everywhere' });
    expect(await refreshed(books, atBooks)).toEqual({ status: 400, error: 'invalid_grant' });
  });

  it('drops the logouts waiting for an app once its sign-in is removed, and lists none for it', async () => {
    await world.signIn.register();
    const chat = await hearingLogouts('dep-chat');
    await sharedApp(world, 'u2', 'dep-chat', 'user');
    chat.answering.status = 503;
    const share = await world.rootDb.accounts.removeShare({ instanceId: 'inst-u1', to: { kind: 'app', id: 'dep-chat' }, personId: 'u2' });
    await world.provider.removedFrom(share!, world.revokedAt());
    await world.provider.deliverLogouts();
    expect(await world.provider.appLogoutsWaiting('inst-u1')).toHaveLength(1);

    expect(await world.provider.revokeDeploymentAppClients('inst-u1', 'dep-chat')).toBe(1);
    expect((await world.rootDb.instances.pendingLogouts()).map((waiting) => waiting.clientId)).not.toContain(chat.client.clientId);
    expect(await world.provider.appLogoutsWaiting('inst-u1')).toEqual([]);
  });

  it('drops the logouts waiting for an app client removed by itself', async () => {
    await world.signIn.register();
    const chat = await hearingLogouts('dep-chat');
    await sharedApp(world, 'u2', 'dep-chat', 'user');
    chat.answering.status = 503;
    const share = await world.rootDb.accounts.removeShare({ instanceId: 'inst-u1', to: { kind: 'app', id: 'dep-chat' }, personId: 'u2' });
    await world.provider.removedFrom(share!, world.revokedAt());
    await world.provider.deliverLogouts();

    expect(await world.provider.revokeAppClient('inst-u1', chat.client.clientId)).toBe(true);
    expect((await world.rootDb.instances.pendingLogouts()).map((waiting) => waiting.clientId)).not.toContain(chat.client.clientId);
  });

  it('keeps a logout the app did not take, tries it again, and lists it for the Koala until the app takes it', async () => {
    await world.signIn.register();
    const chat = await hearingLogouts('dep-chat');
    await sharedApp(world, 'u2', 'dep-chat', 'user');
    chat.answering.status = 503;
    const at = world.revokedAt();
    const share = await world.rootDb.accounts.removeShare({ instanceId: 'inst-u1', to: { kind: 'app', id: 'dep-chat' }, personId: 'u2' });
    await world.provider.removedFrom(share!, at);
    await world.provider.deliverLogouts();
    expect(await world.provider.appLogoutsWaiting('inst-u1')).toEqual([
      { app: 'dep-chat', name: 'dep-chat app', email: 'u2@example.com', why: 'removed-from-app', since: at, attempts: 1, lastError: 'answered 503', lastTriedAt: matching(/^\d{4}-/) },
    ]);
    expect(await world.provider.appLogoutsWaiting('inst-other')).toEqual([]);

    chat.answering.status = 200;
    await world.provider.deliverLogouts();
    expect(chat.heard).toEqual([loggedOut('u2')]);
    expect(await world.provider.appLogoutsWaiting('inst-u1')).toEqual([]);
  });
}

export function runTokensThroughRoot<S extends Served>(world: SignInWorld<S>): void {
  const runTokenOf = async (accessToken: string) => (await jwtVerify(accessToken, createRemoteJWKSet(new URL(`${world.root.url}/oidc/jwks`)), {
    issuer: `${world.root.url}/oidc`, audience: runResourceOf('inst-u1'), typ: 'at+jwt',
  })).payload;

  it('gives a run of its owner a token of its own for this instance, stamped with their claims as the run started, through every renewal', async () => {
    await world.signIn.register();
    await world.signInAs('u1');
    const owner = (await world.rootDb.accounts.getUserById('u1'))!;
    const atStart = claimsFor(owner, { kind: 'instance', owner: 'u1' });

    const run = await world.signIn.runToken('run-1', 'u1');
    expect(await runTokenOf(run.accessToken)).toMatchObject({ sub: 'u1', koala_run: 'run-1', act: { sub: 'inst-u1' }, koala_claims: atStart });

    await world.rootDb.accounts.saveUser({ ...owner, space: { person: 'u2' } } as never);
    expect(claimsFor((await world.rootDb.accounts.getUserById('u1'))!, { kind: 'instance', owner: 'u1' })).not.toEqual(atStart);
    const renewed = await world.signIn.renewRunToken(run.refreshToken);
    expect(renewed.refreshToken).not.toBe(run.refreshToken);
    expect(await runTokenOf(renewed.accessToken)).toMatchObject({ sub: 'u1', koala_run: 'run-1', koala_claims: atStart });
  });

  it('gives a run a token that lives five minutes, and each renewal of it too', async () => {
    await world.signIn.register();
    await world.signInAs('u1');
    const run = await world.signIn.runToken('run-1', 'u1');
    const lifetime = async (accessToken: string) => {
      const { exp, iat } = await runTokenOf(accessToken);
      return (exp ?? 0) - (iat ?? 0);
    };
    expect(await lifetime(run.accessToken)).toBe(RUN_TOKEN_SECONDS);
    expect(await lifetime((await world.signIn.renewRunToken(run.refreshToken)).accessToken)).toBe(RUN_TOKEN_SECONDS);
  });

  it('names the check space a run token was asked for, through every renewal, and names none when none was asked for', async () => {
    await world.signIn.register();
    await world.signInAs('u1');
    const inSpace = await world.signIn.runToken('check-1', 'u1', 'space-a');
    expect(await runTokenOf(inSpace.accessToken)).toMatchObject({ sub: 'u1', koala_run: 'check-1', koala_space: 'space-a' });
    expect(await runTokenOf((await world.signIn.renewRunToken(inSpace.refreshToken)).accessToken)).toMatchObject({ koala_run: 'check-1', koala_space: 'space-a' });
    expect(await runTokenOf((await world.signIn.runToken('run-1', 'u1')).accessToken)).not.toHaveProperty('koala_space');
  });

  it('gives no run token for a person not signed in to this instance, none once they sign out everywhere, and none for a run that ended', async () => {
    await world.signIn.register();
    await expect(world.signIn.runToken('run-1', 'u1')).rejects.toThrow(/not signed in to this Koala/);

    await world.signInAs('u1');
    const ended = await world.signIn.runToken('run-ended', 'u1');
    await world.signIn.endRunToken(ended.refreshToken);
    await expect(world.signIn.renewRunToken(ended.refreshToken)).rejects.toThrow();

    const live = await world.signIn.runToken('run-live', 'u1');
    await world.provider.revoke({ personId: 'u1', at: world.revokedAt(), because: 'signed-out-everywhere' });
    await expect(world.signIn.renewRunToken(live.refreshToken)).rejects.toThrow();
    await expect(world.signIn.runToken('run-after', 'u1')).rejects.toThrow(/not signed in to this Koala/);
  });

  const onProject = (personId: string, projectId: string) => joinedProject(world, personId, projectId);

  it('gives a run someone on a project asked for a token of theirs, stamped with their claims on this Koala as the run started, through every renewal', async () => {
    await world.signIn.register();
    await onProject('u2', 'p1');
    await world.signInAs('u2');
    const theirs = [{ role: 'person' }, { role: 'collaborator', project: 'p1' }];

    const run = await world.signIn.runToken('run-2', 'u2');
    expect(await runTokenOf(run.accessToken)).toMatchObject({ sub: 'u2', koala_run: 'run-2', act: { sub: 'inst-u1' }, koala_claims: theirs });

    await onProject('u2', 'p2');
    const renewed = await world.signIn.renewRunToken(run.refreshToken);
    expect(await runTokenOf(renewed.accessToken)).toMatchObject({ sub: 'u2', koala_run: 'run-2', koala_claims: theirs });
  });

  it('gives no run token for someone on no project of this Koala though root signed them in, nor for someone on one who is not signed in here', async () => {
    await world.signIn.register();
    await world.signInAs('u2');
    await expect(world.signIn.runToken('run-stranger', 'u2')).rejects.toThrow(/u2 is on nothing of this Koala, so no run acts for them/);

    await onProject('u2', 'p1');
    await expect(world.signIn.runToken('run-early', 'u2')).rejects.toThrow(/not signed in to this Koala/);
    await world.signInAs('u2');
    const live = await world.signIn.runToken('run-live', 'u2');
    await world.provider.revoke({ personId: 'u2', at: world.revokedAt(), because: 'signed-out-everywhere' });
    await expect(world.signIn.renewRunToken(live.refreshToken)).rejects.toThrow();
    await expect(world.signIn.runToken('run-after', 'u2')).rejects.toThrow(/not signed in to this Koala/);
  });
}

export function appTokensThroughRoot<S extends Served>(world: SignInWorld<S>): void {
  const appTokenFor = async (deploymentId: string): Promise<string> => {
    const client = await world.provider.createAppClient({ instanceId: 'inst-u1', ownerId: 'u1', deploymentId, kind: 'app-api', name: 'Zapier' });
    const answer = await fetch(`${world.root.url}/oidc/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${client.clientId}:${client.clientSecret}`).toString('base64')}` },
      body: new URLSearchParams({ grant_type: 'client_credentials', scope: APP_SCOPE, resource: appResourceOf('inst-u1', deploymentId) }),
    });
    if (!answer.ok) throw new Error(`root gave no app token (${answer.status}): ${await answer.text()}`);
    return ((await answer.json()) as { access_token: string }).access_token;
  };

  it('takes a token root issued for one of its apps as its owner\'s, and refuses it at any other app', async () => {
    await world.signIn.register();
    const token = await appTokenFor('dep-shop');
    const owner = (await world.rootDb.accounts.getUserById('u1'))!;
    expect(await world.signIn.checkAppToken(token, 'dep-shop')).toEqual({
      clientId: expect.stringMatching(/^app-api-/) as unknown,
      ownerId: 'u1',
      email: 'u1@example.com',
      name: 'u1',
      deploymentId: 'dep-shop',
      claims: claimsFor(owner, { kind: 'instance', owner: 'u1' }),
      issuedAtMs: anyTime,
    });
    expect(await world.signIn.checkAppToken(token, 'dep-blog')).toEqual(matching(/^the app token could not be checked: /));
  });

  it('refuses a token root signed for the app that does not say whose it is', async () => {
    await world.signIn.register();
    const unnamed = await signedByRoot({ iss: `${world.root.url}/oidc`, aud: appResourceOf('inst-u1', 'dep-shop'), scope: APP_SCOPE, client_id: 'app-api-1', koala_email: 'u1@example.com', koala_deployment: 'dep-shop', koala_claims: [{ role: 'person' }], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 60 }, 'at+jwt');
    expect(await world.signIn.checkAppToken(unnamed, 'dep-shop')).toBe('that token does not carry valid claims for this app');
  });
}

export function runBearersThroughRoot<S extends Served>(world: SignInWorld<S>): void {
  const liveGrant = (runId: string, principal: Principal = { kind: 'person', id: 'u1', claims: [{ role: 'person' }] }) =>
    world.instanceDb.engine.saveRunGrant({ id: `grant-${runId}`, ownerId: principal.id, personId: principal.id, runId, principal, scope: {}, startedBy: 'person', state: 'live', issuedAt: new Date().toISOString() });
  const asBearer = (token: string, cookie?: string) => fetch(`${world.instance.url}/api/whoami`, { headers: { authorization: `Bearer ${token}`, ...(cookie ? { cookie } : {}) } });

  it('takes a run\'s token on this instance as the run\'s person with the claims they had as it started, only while the run\'s grant is live here', async () => {
    await world.signIn.register();
    await world.signInAs('u1');
    await liveGrant('run-1');
    const run = await world.signIn.runToken('run-1', 'u1');
    const me = await asBearer(run.accessToken);
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ id: 'u1', claims: claimsFor((await world.rootDb.accounts.getUserById('u1'))!, { kind: 'instance', owner: 'u1' }) });

    await world.instanceDb.engine.saveRunGrant({ ...(await world.instanceDb.engine.getRunGrantOfRun('run-1'))!, state: 'ended' });
    const after = await asBearer(run.accessToken);
    expect([after.status, (await after.json() as { error: string }).error]).toEqual([401, 'Unauthorized: run run-1 has ended']);
    const unknown = await asBearer((await world.signIn.runToken('run-never', 'u1')).accessToken);
    expect([unknown.status, (await unknown.json() as { error: string }).error]).toEqual([401, 'Unauthorized: run run-never is not known here']);
  });

  it('takes the token of a run someone on a project asked for as theirs, with their project claim and none of the owner\'s, and refuses it for a run of another person', async () => {
    await world.signIn.register();
    await joinedProject(world, 'u2', 'p1');
    await world.signInAs('u2');
    const collaborator: Principal = { kind: 'person', id: 'u2', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }] };
    await liveGrant('run-2', collaborator);
    const me = await asBearer((await world.signIn.runToken('run-2', 'u2')).accessToken);
    expect([me.status, await me.json()]).toEqual([200, having({ id: 'u2', claims: collaborator.claims, permissions: having({ administer: false }) })]);

    await world.signInAs('u1');
    await liveGrant('run-1');
    const crossed = await asBearer((await world.signIn.runToken('run-1', 'u2')).accessToken);
    expect([crossed.status, (await crossed.json() as { error: string }).error]).toEqual([401, 'Unauthorized: run run-1 is not this person\'s']);
  });

  it('refuses a run\'s token once root takes its person\'s access away, as soon as the logout lands', async () => {
    await world.signIn.register();
    await world.signInAs('u1');
    await liveGrant('run-1');
    const run = await world.signIn.runToken('run-1', 'u1');
    expect((await asBearer(run.accessToken)).status).toBe(200);
    await world.provider.revoke({ personId: 'u1', at: world.revokedAt(), because: 'signed-out-everywhere' });
    await world.provider.deliverLogouts();
    const after = await asBearer(run.accessToken);
    expect([after.status, (await after.json() as { error: string }).error]).toEqual([401, 'Unauthorized: run run-1\'s access was taken away']);
  });

  it('refuses a token root did not sign, one for another audience, and one that is not an access token, and never reads the cookie beside a bearer', async () => {
    await world.signIn.register();
    const { instanceJar } = await world.signInAs('u1');
    await liveGrant('run-1');
    const claims = { sub: 'u1', koala_run: 'run-1', koala_claims: [{ role: 'person' }] };
    const signed = (over: { aud?: string; typ?: string; key?: typeof rootSigning }) => new SignJWT(claims)
      .setProtectedHeader({ alg: 'Ed25519', typ: over.typ ?? 'at+jwt', kid: (over.key ?? rootSigning).kid })
      .setIssuer(`${world.root.url}/oidc`).setAudience(over.aud ?? runResourceOf('inst-u1')).setIssuedAt().setExpirationTime('5m')
      .sign((over.key ?? rootSigning).privateKey);
    const refusedFor = async (token: string, cookie?: string) => {
      const answer = await asBearer(token, cookie);
      return [answer.status, (await answer.json() as { error: string }).error];
    };
    expect(await refusedFor(await signed({}))).toEqual([200, undefined]);
    expect(await refusedFor(await signed({ key: identityKeysFrom(generateIdentityKey()) }))).toEqual([401, matching(/^Unauthorized: the run token could not be checked/)]);
    expect(await refusedFor(await signed({ aud: runResourceOf('inst-u2') }))).toEqual([401, matching(/^Unauthorized: the run token could not be checked: .*aud/)]);
    expect(await refusedFor(await signed({ typ: 'JWT' }))).toEqual([401, matching(/^Unauthorized: the run token could not be checked: .*typ/)]);
    expect(await refusedFor('not-a-token', cookieOf(instanceJar))).toEqual([401, matching(/^Unauthorized: the run token could not be checked/)]);
  });

  it('acts as a check space a run token names only when the space is the token\'s person\'s', async () => {
    await world.signIn.register();
    await world.signInAs('u1');
    await liveGrant('check-1');
    const space = (id: string, person: string) => world.instanceDb.accounts.saveUser({ id, email: `${id}@spaces.koala`, emailVerified: true, twoFactorEnabled: false, createdAt: '2026-11-21T00:00:00.000Z', space: { person } } as never);
    await space('space-a', 'u1');
    await space('space-x', 'u2');
    const mine = await asBearer((await world.signIn.runToken('check-1', 'u1', 'space-a')).accessToken);
    expect(await mine.json()).toMatchObject({ id: 'space-a', claims: [{ role: 'person' }, { role: 'space-of', person: 'u1' }] });
    const theirs = await asBearer((await world.signIn.runToken('check-1', 'u1', 'space-x')).accessToken);
    expect([theirs.status, (await theirs.json() as { error: string }).error]).toEqual([401, 'Unauthorized: space-x is not a check space of this run\'s person']);
    const gone = await asBearer((await world.signIn.runToken('check-1', 'u1', 'space-gone')).accessToken);
    expect([gone.status, (await gone.json() as { error: string }).error]).toEqual([401, 'Unauthorized: space-gone is not a check space of this run\'s person']);
  });
}

export function machinesThroughRoot<S extends Served>(world: SignInWorld<S>): void {
  const machineAt = (code: string, key: string): MachineClient => machineClientOf({ rootUrl: world.root.url, deviceId: 'desk-1', key, registrationCode: code });
  const desk = () => world.rootDb.machines.saveLocalAgentDevice({ id: 'desk-1', ownerId: 'u1', name: 'desk', rootDir: '/home/u1/koala', createdAt: '2026-11-21T00:00:00.000Z' });

  it('registers a machine at root with the one-use code its join gave it, as a client of its owner that takes only its own tokens, and refuses the code a second time and the machine once it is removed', async () => {
    await desk();
    const code = await world.provider.machineRegistrationCode({ id: 'desk-1', ownerId: 'u1' });
    const key = newClientKey();
    const keys = clientKeysFrom(key);
    const machine = machineAt(code, key);
    await machine.register();
    const [device] = await world.rootDb.machines.getLocalAgentDevices();
    expect(device?.signIn).toEqual({ jwk: clientPublicJwkOf(keys), since: matching(/^\d{4}-/) });
    expect(JSON.stringify(device)).not.toContain(String((keys.privateKey.export({ format: 'jwk' }) as { d?: string }).d));
    expect(await world.provider.serviceCaller(await machine.token())).toBeUndefined();
    await expect(machineAt(code, newClientKey()).register()).rejects.toThrow(MACHINE_REGISTRATION_REFUSED);
    expect(await world.rootDb.instances.oidcTakeRegistration(world.registrationCode)).toEqual({ kind: 'instance', id: 'inst-u1' });
    await world.rootDb.machines.deleteLocalAgentDevice('desk-1');
    await expect(machineAt(code, key).token()).rejects.toMatchObject({ error: 'invalid_client' });
  });

  it('refuses a token the machine took with a key it no longer holds, so an agent the join replaced cannot act as the machine for its token\'s last minutes', async () => {
    await desk();
    const before = machineAt(await world.provider.machineRegistrationCode({ id: 'desk-1', ownerId: 'u1' }), newClientKey());
    await before.register();
    const replacedToken = await before.token();
    expect(await world.provider.machineCaller(replacedToken)).toMatchObject({ deviceId: 'desk-1', ownerId: 'u1' });
    await world.rootDb.machines.updateLocalAgentDevice('desk-1', { unset: ['signIn'] });
    const after = machineAt(await world.provider.machineRegistrationCode({ id: 'desk-1', ownerId: 'u1' }), newClientKey());
    await after.register();
    expect(await world.provider.machineCaller(replacedToken)).toBeUndefined();
    expect(await world.provider.machineCaller(await after.token())).toMatchObject({ deviceId: 'desk-1', ownerId: 'u1' });
  });

  it('replaces a machine\'s key through registration management with a one-use access token root gives it, after which root keeps only the new public key once the machine first uses it and refuses a token of the old one', async () => {
    await desk();
    const machine = machineAt(await world.provider.machineRegistrationCode({ id: 'desk-1', ownerId: 'u1' }), newClientKey());
    await machine.register();
    const oldToken = await machine.token();
    const offer = await world.provider.keyReplacement('desk-1');
    const next = newClientKey();
    await machine.replaceKey(offer, next);
    const [device] = await world.rootDb.machines.getLocalAgentDevices();
    expect(device?.signIn?.jwk).toEqual(clientPublicJwkOf(clientKeysFrom(next)));
    expect(JSON.stringify(device)).not.toContain(offer.registrationAccessToken);
    expect(await world.provider.machineCaller(await machine.token())).toMatchObject({ deviceId: 'desk-1', ownerId: 'u1' });
    expect(await world.provider.machineCaller(oldToken)).toBeUndefined();
    await expect(machine.replaceKey(offer, newClientKey())).rejects.toThrow(KEY_REPLACEMENT_REFUSED);
    expect((await world.rootDb.machines.getLocalAgentDevices())[0]?.signIn?.jwk).toEqual(clientPublicJwkOf(clientKeysFrom(next)));
  });

  const asPrometheus = (metrics: MetricsClient): Promise<number> => fetch(rootTokenUrlOf(world.root.url), {
    method: 'POST',
    headers: { authorization: `Basic ${Buffer.from(`${encodeURIComponent(metrics.clientId)}:${encodeURIComponent(metrics.clientSecret)}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: METRICS_SCOPE, resource: runResourceOf('inst-u1') }).toString(),
  }).then((answer) => answer.status);
  const asMachine = async (key: string): Promise<boolean> => {
    const token = await machineClientOf({ rootUrl: world.root.url, deviceId: 'desk-1', key }).tokenIfKnown();
    return token !== undefined && (await world.provider.machineCaller(token)) !== undefined;
  };
  const replacementLost = async (key: string, next: string): Promise<MetricsClient> => {
    let lost: Record<string, unknown> | undefined;
    const answerLost: typeof fetch = async (input, init) => {
      const answer = await fetch(input, init);
      if (init?.method !== 'PUT') return answer;
      lost = await answer.json() as Record<string, unknown>;
      throw new Error('the connection dropped before root\'s answer came');
    };
    const machine = machineClientOf({ rootUrl: world.root.url, deviceId: 'desk-1', key, reach: answerLost });
    await expect(machine.replaceKey(await world.provider.keyReplacement('desk-1'), next)).rejects.toThrow('the connection dropped');
    return metricsClientFrom(lost);
  };

  it('keeps a machine\'s old key and its Prometheus\'s old secret working when root\'s answer to a replacement is lost, gives the same waiting secret when the machine asks again with its old key, and ends each old one at the first use of its new one', async () => {
    await desk();
    const first = newClientKey();
    const machine = machineAt(await world.provider.machineRegistrationCode({ id: 'desk-1', ownerId: 'u1' }), first);
    const firstMetrics = await machine.registerMachine();
    const oldToken = await machine.token();
    const waiting = await replacementLost(first, newClientKey());
    expect(waiting.clientSecret).not.toBe(firstMetrics.clientSecret);
    expect(await asMachine(first)).toBe(true);
    expect(await world.provider.machineCaller(oldToken)).toMatchObject({ deviceId: 'desk-1' });
    expect(await asPrometheus(firstMetrics)).toBe(200);

    const third = newClientKey();
    expect(await machine.replaceKey(await world.provider.keyReplacement('desk-1'), third)).toEqual(waiting);
    expect(await asMachine(first)).toBe(true);
    expect(await asMachine(third)).toBe(true);
    expect(await asMachine(first)).toBe(false);
    expect(await world.provider.machineCaller(oldToken)).toBeUndefined();
    expect(await asPrometheus(firstMetrics)).toBe(200);
    expect(await asPrometheus(waiting)).toBe(200);
    expect(await asPrometheus(firstMetrics)).toBe(401);
    expect(await asPrometheus(waiting)).toBe(200);
  });

  it('ends the old and the waiting key and secret of a machine at once when it is removed while root\'s answer to a replacement was lost', async () => {
    await desk();
    const first = newClientKey();
    const firstMetrics = await machineAt(await world.provider.machineRegistrationCode({ id: 'desk-1', ownerId: 'u1' }), first).registerMachine();
    const next = newClientKey();
    const waiting = await replacementLost(first, next);
    await world.rootDb.machines.deleteLocalAgentDevice('desk-1');
    expect([await asMachine(first), await asMachine(next), await asPrometheus(firstMetrics), await asPrometheus(waiting)]).toEqual([false, false, 401, 401]);
  });

  it('refuses a machine whose key has lived its 90 days, and names when a live key ends', async () => {
    await desk();
    const machine = machineAt(await world.provider.machineRegistrationCode({ id: 'desk-1', ownerId: 'u1' }), newClientKey());
    await machine.register();
    const signIn = (await world.rootDb.machines.getLocalAgentDevices())[0]!.signIn!;
    const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
    const since = daysAgo(70);
    await world.rootDb.machines.updateLocalAgentDevice('desk-1', { set: { signIn: { ...signIn, since } } });
    expect(await world.provider.machineCaller(await machine.token())).toMatchObject({ deviceId: 'desk-1', keyEnds: Date.parse(since) + MACHINE_KEY_DAYS * 24 * 3600 * 1000 });
    await world.rootDb.machines.updateLocalAgentDevice('desk-1', { set: { signIn: { ...signIn, since: daysAgo(MACHINE_KEY_DAYS + 1) } } });
    expect(await world.provider.machineCaller(await machine.token())).toBeUndefined();
  });

  const payloadOf = (token: string): Record<string, unknown> => JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as Record<string, unknown>;

  it('gives a machine a five-minute token for its owner\'s Koala, which that Koala takes as the machine, and gives none for another Koala nor to another person\'s machine for this one', async () => {
    await desk();
    const machine = machineAt(await world.provider.machineRegistrationCode({ id: 'desk-1', ownerId: 'u1' }), newClientKey());
    await machine.register();
    const access = await machine.token(runResourceOf('inst-u1'));
    const claims = payloadOf(access);
    expect(claims).toMatchObject({ sub: 'desk-1', client_id: 'desk-1', aud: runResourceOf('inst-u1'), scope: MACHINE_SCOPE, koala_key: matching(/^\w{16}$/) });
    expect(Number(claims.exp) - Number(claims.iat)).toBe(5 * 60);
    expect(await world.signIn.checkMachineToken(access)).toEqual({ deviceId: 'desk-1', until: Number(claims.exp) * 1000 });
    await expect(machine.token(runResourceOf('inst-u2'))).rejects.toMatchObject({ error: 'invalid_target' });

    await world.rootDb.machines.saveLocalAgentDevice({ id: 'lap-2', ownerId: 'u2', name: 'lap', rootDir: '/home/u2/koala', createdAt: '2026-11-21T00:00:00.000Z' });
    const theirs = machineClientOf({ rootUrl: world.root.url, deviceId: 'lap-2', key: newClientKey(), registrationCode: await world.provider.machineRegistrationCode({ id: 'lap-2', ownerId: 'u2' }) });
    await theirs.register();
    await expect(theirs.token(runResourceOf('inst-u1'))).rejects.toMatchObject({ error: 'invalid_target' });
  });

  it('refuses at the Koala a machine token for another Koala, one that ran out, one root\'s key did not sign, and a run\'s token', async () => {
    const now = Math.floor(Date.now() / 1000);
    const claims = { sub: 'desk-1', client_id: 'desk-1', scope: MACHINE_SCOPE, koala_key: 'abcdef0123456789', iss: `${world.root.url}/oidc`, aud: runResourceOf('inst-u1'), iat: now, exp: now + 300 };
    const signed = (over: Record<string, unknown>, key = rootSigning) => new SignJWT({ ...claims, ...over }).setProtectedHeader({ alg: 'Ed25519', typ: 'at+jwt', kid: key.kid }).sign(key.privateKey);
    expect(await world.signIn.checkMachineToken(await signed({}))).toEqual({ deviceId: 'desk-1', until: (now + 300) * 1000 });
    expect(await world.signIn.checkMachineToken(await signed({ aud: runResourceOf('inst-u2') }))).toEqual(matching(/^the machine's token could not be checked: .*aud/));
    expect(await world.signIn.checkMachineToken(await signed({ iat: now - 600, exp: now - 300 }))).toEqual(matching(/^the machine's token could not be checked: .*exp/));
    const oldKey = { ...identityKeysFrom(generateIdentityKey()), kid: rootSigning.kid };
    expect(await world.signIn.checkMachineToken(await signed({}, oldKey))).toEqual(matching(/^the machine's token could not be checked: .*signature/));
    expect(await world.signIn.checkMachineToken(await signed({ scope: 'koala:run', sub: 'u1', client_id: 'inst-u1' }))).toBe('the token is not a machine\'s');
  });
}
