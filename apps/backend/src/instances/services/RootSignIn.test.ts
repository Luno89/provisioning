import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { mock } from 'vitest-mock-extended';
import { encryptValue, reopening, type BrowserPerson } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { http, HttpResponse, interceptHttp } from '@koala/engine-core/testing/http';
import { serveInProcess } from '../testing/serve-in-process.js';
import { InstanceReach, type ReachFetchers } from './InstanceReach.js';
import { RootClient } from './RootClient.js';
import { appSignInThroughRoot, appTokensThroughRoot, machinesThroughRoot, rootSignInWorld, signingInThroughRoot, sessionsThroughRoot,logoutKeptFromAPrivateAddress, having, sessionIdOf, signedByRoot, type Served } from '../testing/root-sign-in-behaviour.js';
import { theCliThroughRoot } from '../testing/cli-through-root.js';

const containing =(text: string): unknown => expect.stringContaining(text);
const anyText = (): unknown => expect.any(String);

interface Answering extends Served { up: boolean }

const sameWorld = (): ReachFetchers => {
  const fetchers = mock<ReachFetchers>();
  fetchers.open.mockImplementation(((url: string | URL | Request, init?: RequestInit) => fetch(url, init)) as never);
  return fetchers;
};

const after = (): string => new Date(Date.now() + 1000).toISOString();

const world = rootSignInWorld<Answering>({
  databases: { root: async () => memoryDatabase(), instance: async () => memoryDatabase() },
  serve: async (name) => ({ url: `http://${name}.test`, app: express(), up: true }),
  reach: () => new InstanceReach({ open: true }, sameWorld()),
  alias: () => 'http://root-alias.test',
  revokedAt: after,
  goDown: async (served) => { served.up = false; },
  comeBack: async (served) => { served.up = true; },
});

const answerFor = (place: () => Answering) => ({ request }: { request: Request }) => {
  const served = place();
  return served.up ? serveInProcess(served.app, request) : HttpResponse.error();
};

interceptHttp(
  http.all('http://root.test/*', answerFor(() => world.root)),
  http.all('http://root-alias.test/*', answerFor(() => world.root)),
  http.all('http://instance.test/*', answerFor(() => world.instance)),
  http.all('http://app.test/*', answerFor(() => world.app)),
);

describe('signing in on an instance through root\'s OpenID provider', () => {
  signingInThroughRoot(world);

  it('keeps delivering a revocation on its own, waiting longer each time, until the instance answers', async () => {
    await world.signIn.register();
    const { instanceJar } = await world.signInAs('u1');
    world.instance.up = false;
    world.provider.keepDelivering(reopening(20));
    await world.provider.revoke({ personId: 'u1', at: after(), because: 'account-removed' });
    await vi.waitFor(async () => expect((await world.rootDb.instances.pendingLogouts())[0]?.attempts).toBeGreaterThanOrEqual(2));
    world.instance.up = true;
    await vi.waitFor(async () => expect(await world.rootDb.instances.pendingLogouts()).toEqual([]), { timeout: 5_000 });
    expect((await world.whoami(instanceJar)).status).toBe(401);
    world.provider.stopDelivering();
  });

  it('in production sends a logout only where its check for public addresses lets it', async () => {
    const refusing = mock<ReachFetchers>();
    refusing.public.mockRejectedValue(new Error('Koala does not reach that from here: 127.0.0.1 is a private, loopback, mesh or reserved address'));
    await logoutKeptFromAPrivateAddress(world, new InstanceReach({ open: false, domain: 'koala.dev' }, refusing));
  });

  sessionsThroughRoot(world);
});

describe('machines as clients of root', () => {
  machinesThroughRoot(world);
});

describe('an app\'s API tokens checked at the instance', () => {
  appTokensThroughRoot(world);
});

describe('signing in to an app through root, by who it is shared with', () => {
  appSignInThroughRoot(world);
});

theCliThroughRoot(world);

describe('what an instance does when the sign-in does not go through', () => {
  it('refuses a return from root that did not start in this browser', async () => {
    await world.signIn.register();
    const nothing = await world.signIn.callback(new URL(`${world.instance.url}/api/auth/oidc/callback?code=c&state=s`), undefined);
    expect(nothing).toEqual({ ok: false, status: 400, error: 'this sign-in did not start in this browser — sign in again from here' });
    const started = await world.signIn.start('/projects');
    expect(started.started.next).toBe('/projects');
    const forged = await world.signIn.callback(new URL(`${world.instance.url}/api/auth/oidc/callback?code=c&state=another`), started.started);
    expect(forged).toMatchObject({ ok: false, status: 401 });
    const partial = await world.signIn.callback(new URL(`${world.instance.url}/api/auth/oidc/callback`), { state: 's' } as never);
    expect(partial).toMatchObject({ ok: false, status: 400 });
  });

  it('says which part of root\'s answer did not match, never what was in it', async () => {
    await world.signIn.register();
    const started = await world.signIn.start(undefined);
    const code = 'secret-authorization-code-1234567890';
    const elsewhere = await world.signIn.callback(new URL(`${world.instance.url}/api/auth/oidc/callback?code=${code}&state=${started.started.state}&iss=${encodeURIComponent('https://elsewhere.example')}`), started.started);
    expect(elsewhere).toEqual({ ok: false, status: 401, error: 'invalid response encountered: unexpected "iss" (issuer) response parameter value' });
    const forged = await world.signIn.callback(new URL(`${world.instance.url}/api/auth/oidc/callback?code=${code}&state=another`), started.started);
    expect(forged).toEqual({ ok: false, status: 401, error: 'invalid response encountered: response parameter "iss" (issuer) missing' });
    expect(JSON.stringify([elsewhere, forged])).not.toContain(code);
  });

  it('starts a sign-in that keeps only a path of its own to go back to, with an address back to itself', async () => {
    await world.signIn.register();
    expect(world.signIn.redirectUri).toBe(`${world.instance.url}/api/auth/oidc/callback`);
    expect(world.signIn.issuer).toBe(`${world.root.url}/oidc`);
    const started = await world.signIn.start('//evil.example.com');
    expect(started.started.next).toBeUndefined();
    const url = new URL(started.url);
    expect(url.origin).toBe(world.root.url);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('prompt')).toBe('login');
    expect(url.searchParams.get('redirect_uri')).toBe(world.signIn.redirectUri);
  });

  it('holds no one for a session root has revoked', async () => {
    await world.signIn.register();
    const { instanceJar } = await world.signInAs('u1');
    expect((await world.heldPerson(instanceJar))?.sub).toBe('u1');
    await world.provider.revoke({ personId: 'u1', at: after(), because: 'signed-out-everywhere' });
    await world.provider.deliverLogouts();
    expect(await world.heldPerson(instanceJar)).toBeUndefined();
  });

  it('takes a logout token only when it is a string root signed for this client and for ending sessions', async () => {
    await world.signIn.register();
    expect(await world.signIn.backchannel(undefined)).toEqual({ ok: false, error: 'send the logout token as logout_token' });
    expect(await world.signIn.backchannel('garbage')).toMatchObject({ ok: false, error: containing('the logout token could not be checked') });
    const forPerson = await world.provider.logoutToken({ id: 'd1', clientId: 'inst-u1', url: 'x', subject: 'u1', revokedAt: after(), why: 'member-removed' as never, attempts: 0 } as never);
    expect(await world.signIn.backchannel(forPerson)).toEqual({ ok: false, error: 'that is not a logout token' });
    const elsewhere = await world.provider.logoutToken({ id: 'd2', clientId: 'inst-other', url: 'x', subject: 'u1', revokedAt: after(), why: 'signed-out-everywhere', attempts: 0 } as never);
    expect(await world.signIn.backchannel(elsewhere)).toMatchObject({ ok: false, error: containing('the logout token could not be checked') });
    const good = await world.provider.logoutToken({ id: 'd3', clientId: 'inst-u1', url: 'x', subject: 'u1', revokedAt: after(), why: 'signed-out-everywhere', attempts: 0 } as never);
    expect(await world.signIn.backchannel(good)).toEqual({ ok: true });
    expect(world.heard).toEqual([having({ personId: 'u1' })]);
  });

  it('takes each logout token once and only with its expiry, and answers only once everything the person held here was revoked', async () => {
    await world.signIn.register();
    const delivery = (id: string) => ({ id, clientId: 'inst-u1', url: 'x', subject: 'u1', revokedAt: after(), why: 'signed-out-everywhere', attempts: 0 }) as never;
    const once = await world.provider.logoutToken(delivery('d1'));
    expect(await world.signIn.backchannel(once)).toEqual({ ok: true });
    expect(await world.signIn.backchannel(once)).toEqual({ ok: false, error: 'that logout token was already taken' });

    const now = Math.floor(Date.now() / 1000);
    const lasting = await signedByRoot({ iss: world.signIn.issuer, aud: 'inst-u1', sub: 'u1', iat: now, jti: 'no-expiry', events: { 'http://schemas.openid.net/event/backchannel-logout': {} }, koala_revoked_at: after(), koala_why: 'signed-out-everywhere' }, 'logout+jwt');
    expect(await world.signIn.backchannel(lasting)).toMatchObject({ ok: false, error: containing('the logout token could not be checked: missing required "exp" claim') });

    world.breakRevocations('the run grants could not be read');
    expect(await world.signIn.backchannel(await world.provider.logoutToken(delivery('d2')))).toEqual({ ok: false, error: 'not everything u1 held here could be revoked yet: the run grants could not be read' });
    world.breakRevocations(undefined);
    expect(await world.signIn.backchannel(await world.provider.logoutToken(delivery('d3')))).toEqual({ ok: true });
  });

  describe('told of one revocation more than once', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
    afterEach(() => { vi.useRealTimers(); });

    const later = (ms: number): void => { vi.setSystemTime(Date.now() + ms); };
    const toldAgain = async (id: string, revokedAt: string) =>
      world.signIn.backchannel(await world.provider.logoutToken({ id, clientId: 'inst-u1', url: 'x', subject: 'u1', revokedAt, why: 'signed-out-everywhere', attempts: 0 } as never));

    it('ends every session that began before the revocation, by root\'s clock, and none the person began since', async () => {
      await world.signIn.register();
      const before = (await world.signInAs('u1')).instanceJar;
      later(5_000);
      const revokedAt = new Date().toISOString();
      world.breakRevocations('the run grants could not be read');
      expect(await toldAgain('d1', revokedAt)).toMatchObject({ ok: false });
      expect(await world.heldPerson(before)).toBeUndefined();

      later(5_000);
      const since = (await world.signInAs('u1')).instanceJar;
      expect(await toldAgain('d2', revokedAt)).toMatchObject({ ok: false });
      world.breakRevocations(undefined);
      expect(await toldAgain('d3', revokedAt)).toEqual({ ok: true });
      expect(await world.heldPerson(since)).toMatchObject({ sub: 'u1' });
      expect((await world.whoami(since)).status).toBe(200);
    });

    it('says to every part of the Koala that someone left, and forgets them, but not once they were invited again and signed in since', async () => {
      const invited = async (code: string) => {
        await world.rootDb.accounts.saveInvite({ id: `i-${code}`, codeHash: code, createdBy: 'u1', createdAt: '2026-12-18T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', email: 'u2@example.com', app: { instanceId: 'inst-u1', app: 'books', name: 'books', as: 'user' } });
        await world.rootDb.accounts.joinByInvite(code, 'u2', '2026-12-18T01:00:00.000Z');
      };
      const toldTheyLeft = async (id: string, revokedAt: string) =>
        world.signIn.backchannel(await world.provider.logoutToken({ id, clientId: 'inst-u1', url: 'x', subject: 'u2', revokedAt, why: 'removed-from-app', appId: 'books', left: true, attempts: 0 }));
      await world.signIn.register();
      await invited('h1');
      await world.signInAs('u2');
      later(5_000);
      const revokedAt = new Date().toISOString();
      expect(await toldTheyLeft('d1', revokedAt)).toEqual({ ok: true });
      expect(world.heard).toEqual([{ personId: 'u2', because: 'removed-from-app', appId: 'books', at: revokedAt, left: true }]);
      expect(await world.instanceDb.accounts.getUserById('u2')).toBeUndefined();

      later(5_000);
      const { instanceJar } = await world.signInAs('u2');
      expect(await toldTheyLeft('d2', revokedAt)).toEqual({ ok: true });
      expect(await world.heldPerson(instanceJar)).toMatchObject({ sub: 'u2' });
      expect(await world.instanceDb.accounts.getUserById('u2')).toMatchObject({ email: 'u2@example.com' });
    });

    it('ends a session that began before the revocation though it was renewed since, and one that began on a Koala whose own clock runs ahead of root\'s', async () => {
      await world.signIn.register();
      world.offset = 60 * 60_000;
      const { instanceJar } = await world.signInAs('u1');
      const person = (await world.heldPerson(instanceJar))!;
      later(5_000);
      const revokedAt = new Date().toISOString();
      later(5_000);
      expect(await world.sessions.renewOf('u1', world.signIn)).toMatchObject({ renewed: [sessionIdOf(instanceJar)] });
      expect((await world.heldPerson(instanceJar))!.tokens.refresh).not.toBe(person.tokens.refresh);
      expect(await toldAgain('d1', revokedAt)).toEqual({ ok: true });
      expect(await world.heldPerson(instanceJar)).toBeUndefined();
    });
  });

  it('says root has not registered it yet, and tries again until it has', async () => {
    world.instance.up = true;
    world.root.up = false;
    const said: string[] = [];
    let first!: () => void;
    const saidOnce = new Promise<void>((done) => { first = done; });
    world.signIn.keepRegistering((message) => { said.push(message); first(); }, reopening(5));
    await saidOnce;
    expect(said.length).toBeGreaterThanOrEqual(1);
    expect(said[0]).toMatch(/^root has not registered this instance yet: .*; trying again in 0 s$/);
    world.root.up = true;
    await world.signIn.registered;
    expect(await world.rootDb.instances.getInstances('u1')).toEqual([having({ signIn: having({}) })]);
  });

  it('waits, saying so, while root\'s name does not resolve here yet, and registers once it does', async () => {
    let resolves = false;
    const reach: typeof fetch = async (input, init) => {
      if (!resolves) throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND root.test'), { code: 'ENOTFOUND' }) });
      return fetch(input, init);
    };
    const starting = new RootClient({ kind: 'instance', clientId: 'inst-u1', rootUrl: world.root.url, publicUrl: world.instance.url, owner: 'u1', keys: world.clientKeys, registrationCode: world.registrationCode, reach });
    const said: string[] = [];
    let first!: () => void;
    const saidOnce = new Promise<void>((done) => { first = done; });
    starting.keepRegistering((message) => { said.push(message); first(); }, reopening(5));
    const outcome = starting.registered.then(() => 'registered', (err: Error) => `refused for good: ${err.message}`);
    await Promise.race([saidOnce, outcome]);
    expect(said[0]).toBe('root has not registered this instance yet: root\'s name root.test does not resolve here yet (ENOTFOUND); trying again in 0 s');
    resolves = true;
    expect(await outcome).toBe('registered');
  });

  it('says what to do when root knows neither its key nor its code', async () => {
    await world.rootDb.instances.oidcTakeRegistration(world.registrationCode);
    await expect(world.signIn.register()).rejects.toThrow('root refused this instance\'s registration code (it was used, or a newer one replaced it), and does not know its key: run the command from My Machines again on the machine that holds your Koala');
  });

  it('asked for a service token while nothing registers it, says so at once rather than waiting on a registration that can never come', async () => {
    let heard = 'still waiting on a registration nothing makes';
    void world.signIn.serviceToken().then(() => { heard = 'a token'; }, (err: Error) => { heard = err.message; });
    await new Promise((done) => setImmediate(done));
    expect(heard).toBe('nothing registers this instance with root, so it would wait for a service token forever');
  });

  it('stops registering once root refuses it for good, and everything waiting on it hears root\'s refusal', async () => {
    await world.rootDb.instances.oidcTakeRegistration(world.registrationCode);
    const said: string[] = [];
    world.signIn.keepRegistering((message) => { said.push(message); }, reopening(5));
    await expect(world.signIn.registered).rejects.toThrow('root refused this instance\'s registration code (it was used, or a newer one replaced it), and does not know its key: run the command from My Machines again on the machine that holds your Koala');
    await expect(world.signIn.serviceToken()).rejects.toThrow('root refused this instance\'s registration code');
    expect(said).toEqual([]);
  });
});

describe('an instance keeping its session with root', () => {
  const heldOnceItsAccessRunsOut = async () => {
    await world.signIn.register();
    const { instanceJar } = await world.signInAs('u1');
    const person = (await world.heldPerson(instanceJar))!;
    world.offset = person.accessExp - Date.now() + 1000;
    return person;
  };

  it('keeps the person as they were while their tokens are still good, and asks root nothing', async () => {
    await world.signIn.register();
    const { instanceJar } = await world.signInAs('u1');
    const person = (await world.heldPerson(instanceJar))!;
    world.root.up = false;
    expect(world.signIn.due(person)).toBe(false);
    expect(await world.sessions.fresh(sessionIdOf(instanceJar)!, person, world.signIn)).toBe(person);
    expect(world.rootDown).toEqual([]);
  });

  it('keeps the person on their last claims while root cannot be reached, says root is down, and ends a person whose refresh token root never gave', async () => {
    const person = await heldOnceItsAccessRunsOut();
    world.root.up = false;
    expect(world.signIn.due(person)).toBe(true);
    expect(await world.signIn.renew(person)).toBe('kept');
    expect(world.rootDown).toEqual([having({ dependency: 'root', reason: anyText() })]);
    world.root.up = true;
    expect(await world.signIn.renew({ ...person, tokens: { ...person.tokens, refresh: encryptValue('never-issued', 'instance-data-key-for-the-round-trip-0001') } })).toBe('ended');
  });

  it('asks root once for a person renewed twice at once', async () => {
    const person = await heldOnceItsAccessRunsOut();
    const [first, second] = await Promise.all([world.signIn.renew(person), world.signIn.renew(person)]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ sub: 'u1', tokens: { refresh: anyText() } });
  });

  it('ends the person when root refuses the refresh token', async () => {
    await world.signIn.register();
    const { instanceJar } = await world.signInAs('u1');
    const person = (await world.heldPerson(instanceJar))!;
    await world.rootDb.instances.oidcForgetAccount('u1');
    world.offset = 10 * 60 * 60 * 1000;
    expect(await world.signIn.renew(person)).toBe('ended');
  });
});

describe('the emails this Koala knows someone by', () => {
  const renamedAtRoot = async (email: string): Promise<void> => {
    await world.rootDb.accounts.saveUser({ ...(await world.rootDb.accounts.getUserById('u1'))!, email });
  };

  it('are every one they signed in with since they first did, kept as such', async () => {
    await world.signIn.register();
    const { rootJar } = await world.signInAs('u1');
    expect(await world.instanceDb.accounts.getUserById('u1')).toMatchObject({ email: 'u1@example.com', everyEmailKept: true });
    for (const email of ['new@example.com', 'u1@example.com', 'newer@example.com']) {
      await renamedAtRoot(email);
      await world.signInAs('u1', undefined, rootJar);
    }
    expect(await world.instanceDb.accounts.getUserById('u1')).toMatchObject({ email: 'newer@example.com', formerEmails: ['u1@example.com', 'new@example.com'], everyEmailKept: true });
  });

  it('are not said to be every one for someone this Koala knew before it kept them', async () => {
    await world.signIn.register();
    await world.instanceDb.accounts.saveUser({ id: 'u1', email: 'u1@example.com', emailVerified: true, twoFactorEnabled: false, createdAt: 'x' });
    const { instanceJar } = await world.signInAs('u1');
    expect(await world.instanceDb.accounts.getUserById('u1')).not.toHaveProperty('everyEmailKept');
    expect((await world.heldPerson(instanceJar))!.claimsAt).toBeGreaterThan(Date.now() - 60_000);
  });
});

describe('a sign-in that is used', () => {
  const DAY = 24 * 60 * 60 * 1000;

  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
  afterEach(() => { vi.useRealTimers(); });

  const signedIn = async (): Promise<BrowserPerson> => {
    await world.signIn.register();
    const { instanceJar } = await world.signInAs('u1');
    return (await world.heldPerson(instanceJar))!;
  };
  const daysPass = (days: number): void => { vi.setSystemTime(Date.now() + days * DAY); };
  const renewed = async (person: BrowserPerson): Promise<BrowserPerson> => {
    const fresh = await world.signIn.renew(person);
    if (typeof fresh === 'string') throw new Error(`the sign-in was ${fresh}`);
    return fresh;
  };

  it('lasts as long as it is used within every 14 days, however long ago it began, and ends after 14 days without use', async () => {
    let person = await signedIn();
    for (const _month of [1, 2, 3]) {
      daysPass(10);
      person = await renewed(person);
    }
    daysPass(15);
    expect(await world.signIn.renew(person)).toBe('ended');
  });

  it('lasts for a run too, whose token still names the run after a month of work', async () => {
    await signedIn();
    let run = await world.signIn.runToken('run-1', 'u1');
    for (const _time of [1, 2, 3]) {
      daysPass(10);
      run = await world.signIn.renewRunToken(run.refreshToken);
    }
    expect(await world.signIn.checkRunToken(run.accessToken)).toMatchObject({ personId: 'u1', runId: 'run-1' });
  });

  it('signed in again at root after 10 days, lasts 14 days from then', async () => {
    await world.signIn.register();
    const { rootJar } = await world.signInAs('u1');
    daysPass(10);
    const { instanceJar } = await world.signInAs('u1', undefined, rootJar);
    const person = (await world.heldPerson(instanceJar))!;
    daysPass(10);
    expect(await world.signIn.renew(person)).toMatchObject({ sub: 'u1' });
  });

  it('does not come back when it is revoked just as its use would lengthen it', async () => {
    const person = await signedIn();
    daysPass(1);
    const store = world.rootDb.instances;
    const extend = store.oidcExtend.bind(store);
    store.oidcExtend = async (...asked) => {
      await store.oidcForgetAccount('u1');
      return extend(...asked);
    };
    await world.signIn.renew(person);
    expect(await store.oidcGrantsOf('u1')).toEqual([]);
    store.oidcExtend = extend;
    expect(await world.signIn.renew(person)).toBe('ended');
  });
});

describe('root sending logouts', () => {

  it('sends nothing for someone who signed in nowhere', async () => {
    await world.rootDb.accounts.saveUser({ id: 'u3', email: 'u3@example.com', emailVerified: true, twoFactorEnabled: false, createdAt: 'x' });
    await world.provider.revoke({ personId: 'u3', at: after(), because: 'signed-out-everywhere' });
    expect(await world.rootDb.instances.pendingLogouts()).toEqual([]);
  });

  it('knows its clients: an instance it registered, and nobody else', async () => {
    await world.signIn.register();
    expect(await world.provider.registration('hub')).toBeUndefined();
    expect(await world.provider.registration('inst-u1')).toMatchObject({ clientId: 'inst-u1' });
    expect(await world.provider.registration('inst-nobody')).toBeUndefined();
    expect(world.provider.issuer).toBe(`${world.root.url}/oidc`);
    expect(world.provider.proxied).toBe(false);
  });

  it('refuses a service token it did not issue', async () => {
    expect(await world.provider.serviceCaller('not-a-token')).toBeUndefined();
  });
});
