import { describe, expect, it, vi } from 'vitest';
import { principalOf, type Claim, type DeploymentMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { EDGE_APP_CALLBACK_PATH, EDGE_START_PATH, signEdgeCookie } from '../lib/edge-auth.js';
import { saveBackChannelApp } from '../../infrastructure/testing/back-channel-app.js';
import { ACCOUNT_APP, saveAccountApp } from '../../infrastructure/testing/account-app.js';
import { signInOwnerSession } from '../testing/edge-people.js';
import { EdgeAuthService, type HandOver } from './EdgeAuthService.js';

const SESSION_KEY = 'edge-test-session-key-at-least-32-chars';
const DATA_KEY = 'edge-test-data-key-at-least-32-chars';
const OWNER = { id: 'owner-1', email: 'alice@example.com', emailVerified: true, twoFactorEnabled: false, createdAt: '2026-12-10T00:00:00Z' };
const CLAIMS = { role: 'instance' as const, instanceOwnerId: OWNER.id };

function dep(over: Partial<DeploymentMetadata> = {}): DeploymentMetadata {
  return {
    id: 'dep-1',
    name: 'odoo',
    clusterId: 'machine-1',
    ownerId: OWNER.id,
    strategy: 'helm',
    appType: 'odoo-project',
    status: 'running',
    isExposedPublicly: true,
    publicHostname: 'odoo-desk.nowrinkles.app',
    publicExposureUrl: 'https://odoo-desk.nowrinkles.app',
    ...over,
  };
}

function setUp(checkAppToken?: NonNullable<ConstructorParameters<typeof EdgeAuthService>[0]['appTokens']>['checkAppToken'], handOver?: HandOver, endLive?: () => Promise<void>) {
  const db = memoryDatabase();
  const service = new EdgeAuthService({
    db,
    sessionSecret: SESSION_KEY,
    dataKey: DATA_KEY,
    publicUrl: 'https://desk.nowrinkles.app',
    claims: CLAIMS,
    appTokens: checkAppToken ? { checkAppToken } : undefined,
    handOver,
    endLive,
    now: () => Date.parse('2026-12-10T12:00:00Z'),
  });
  return { db, service };
}

describe('someone whose access is withdrawn while an app holds a live connection of theirs open', () => {
  it('has the edge end the connections open now, once it would refuse them if they came back', async () => {
    const heldAtTheEnd: unknown[] = [];
    const { db, service } = setUp(undefined, undefined, async () => { heldAtTheEnd.push(await db.instances.oidcFind('EdgeRevokedUser', OWNER.id)); });
    await service.recordUserRevocation({ personId: OWNER.id, because: 'removed-from-app', appId: 'dep-1', at: '2026-12-10T11:59:00.000Z' });
    expect(heldAtTheEnd).toEqual([expect.objectContaining({ at: Date.parse('2026-12-10T11:59:00.000Z') })]);
  });
});

describe('root\'s back-channel logout at the edge', () => {
  it('lets a post through to the exact path an app hears back-channel logout at, since the app checks root\'s signature itself, and nothing else of the app without a sign-in', async () => {
    const { db, service } = setUp();
    await saveBackChannelApp(db, 'chat');
    await db.infrastructure.saveDeployment(dep({ id: 'dep-chat', name: 'chat', appType: 'chat', publicHostname: 'chat-desk.nowrinkles.app', publicExposureUrl: 'https://chat-desk.nowrinkles.app' }));
    await db.infrastructure.saveDeployment(dep());
    const posted = (host: string, uri: string, method = 'POST') => service.checkForwardAuth({ host, uri, proto: 'https', method, accept: 'application/json' });

    expect(await posted('chat-desk.nowrinkles.app', '/oauth/backchannel-logout')).toEqual({ kind: 'allow', headers: {} });
    expect(await posted('chat-desk.nowrinkles.app', '/oauth/backchannel-logout', 'GET')).toMatchObject({ kind: 'deny', status: 401 });
    expect(await posted('chat-desk.nowrinkles.app', '/oauth/backchannel-logout/more')).toMatchObject({ kind: 'deny', status: 401 });
    expect(await posted('chat-desk.nowrinkles.app', '/oauth/backchannel-logout?next=/admin')).toMatchObject({ kind: 'deny', status: 401 });
    expect(await posted('chat-desk.nowrinkles.app', '/api/chats')).toMatchObject({ kind: 'deny', status: 401 });
    expect(await posted('odoo-desk.nowrinkles.app', '/oauth/backchannel-logout')).toMatchObject({ kind: 'deny', status: 401 });
  });
});

describe('the script an app registers as a module, which a browser asks for without its cookies', () => {
  const HOST = 'photos-desk.nowrinkles.app';

  it('lets a read of exactly that file through for anyone, as no one, and nothing else of the app without a sign-in', async () => {
    const { db, service } = setUp();
    await db.infrastructure.saveDeployment(dep({ id: 'dep-photos', name: 'photos', appType: 'immich', publicHostname: HOST, publicExposureUrl: `https://${HOST}` }));
    await db.infrastructure.saveDeployment(dep());
    const asked = (uri: string, method = 'GET', host = HOST) => service.checkForwardAuth({ host, uri, proto: 'https', method, accept: '*/*', secFetchMode: 'same-origin' });

    expect(await asked('/service-worker.js')).toEqual({ kind: 'allow', headers: {} });
    for (const uri of ['/service-worker.js?next=/api/assets', '/service-worker.js/api/assets', '//service-worker.js', '/x/../service-worker.js', '/api/assets', '/']) {
      expect(await asked(uri), uri).toMatchObject({ kind: 'deny', status: 401 });
    }
    for (const method of ['POST', 'PUT', 'DELETE']) expect(await asked('/service-worker.js', method), method).toMatchObject({ kind: 'deny', status: 401 });
    expect(await asked('/service-worker.js', 'GET', 'odoo-desk.nowrinkles.app')).toMatchObject({ kind: 'deny', status: 401 });
  });
});

describe('opening an app Koala makes accounts in', () => {
  const HOST = 'music-desk.nowrinkles.app';
  const SESSION = { set: { token: 'token-of-alice' }, clear: [] };
  const music = (over: Partial<DeploymentMetadata> = {}) => dep({ id: 'dep-music', name: 'Music', appType: ACCOUNT_APP, publicHostname: HOST, publicExposureUrl: `https://${HOST}`, ...over });

  async function opening(handOver: HandOver | undefined, over: Partial<DeploymentMetadata> = {}) {
    const { db, service } = setUp(undefined, handOver);
    await saveAccountApp(db);
    await db.infrastructure.saveDeployment(music(over));
    const principal = principalOf(OWNER, CLAIMS);
    await signInOwnerSession(db, 'sid-1', OWNER, principal);
    const code = async (path = '/app/') => {
      const started = await service.startHandoff({ sessionId: 'sid-1', user: OWNER, principal }, HOST, path);
      if (!started.ok) throw new Error(started.error);
      return new URL(started.redirectTo).searchParams.get('code');
    };
    return { db, service, code };
  }

  it('signs the person in to it as they arrive and hands their browser the session on a page, as their live sign-in says who they are', async () => {
    const handed: unknown[] = [];
    const { service, code } = await opening(async (deploymentId, person) => { handed.push([deploymentId, person]); return SESSION; });
    const completed = await service.completeCallback(await code(), HOST, true);
    expect(completed).toMatchObject({ ok: true, setCookie: expect.stringMatching(/^__Host-koala_edge=/) as string });
    if (!('page' in completed)) throw new Error('expected a page');
    expect(completed.page.html).toContain('token-of-alice');
    expect(completed.page.html).toContain('"next":"/app/"');
    expect(handed).toEqual([['dep-music', { sub: OWNER.id, email: OWNER.email, claims: principalOf(OWNER, CLAIMS).claims, claimsAt: expect.any(Number) as number }]]);
  });

  it('says why when it cannot, offers to try again where they were going, and lets them no further, since another person\'s session may be in that browser', async () => {
    const { service, code } = await opening(async () => { throw new Error('its machine is off'); });
    const completed = await service.completeCallback(await code('/app/?a=1'), HOST, true);
    expect(completed).toMatchObject({ ok: false, status: 503 });
    expect(completed).not.toHaveProperty('setCookie');
    if (!('page' in completed)) throw new Error('expected a page');
    expect(completed.page.html).toContain('Koala could not sign you in to Music: its machine is off');
    expect(completed.page.html).toContain('<a href="/.koala/auth/start?path=%2Fapp%2F%3Fa%3D1">Try again</a>');
  });

  it('signs nobody in whose sign-in to the Koala ended on the way, or who may no longer use it', async () => {
    const asked: string[] = [];
    const { db, service, code } = await opening(async () => { asked.push('handed over'); return SESSION; });
    const late = await code();
    const elsewhere = await code();
    await db.infrastructure.saveDeployment(music({ ownerId: 'someone-else' }));
    await signInOwnerSession(db, 'sid-1', OWNER, { ...principalOf(OWNER, CLAIMS), claims: [{ role: 'person' }] });
    expect(await service.completeCallback(elsewhere, HOST, true)).toMatchObject({ ok: false, status: 403 });
    await db.platform.endBrowserSessions({ sub: OWNER.id });
    expect(await service.completeCallback(late, HOST, true)).toMatchObject({ ok: false, status: 401 });
    expect(asked).toEqual([]);
  });

  it('takes someone whose session in it lapsed back through Koala, wherever they were', async () => {
    const { service } = await opening(async () => SESSION);
    expect(await service.signInAgain(HOST, '/app/#/album')).toEqual({ kind: 'redirect', location: `https://desk.nowrinkles.app${EDGE_START_PATH}?host=${HOST}&path=%2Fapp%2F%23%2Falbum` });
    expect(await service.signInAgain(HOST, undefined)).toEqual({ kind: 'redirect', location: `https://desk.nowrinkles.app${EDGE_START_PATH}?host=${HOST}&path=%2F` });
    expect(await service.signInAgain('nothing.nowrinkles.app', '/')).toMatchObject({ kind: 'deny', status: 403 });
  });

  it('leaves someone at the login of an app that keeps its own, and says so when they ask for Koala there', async () => {
    const { service, code } = await opening(async () => { throw new Error('nobody is handed over here'); }, { keepsOwnLogin: true, signInReason: 'Music has accounts Koala did not make' });
    expect(await service.completeCallback(await code(), HOST, true)).toMatchObject({ ok: true, redirectTo: '/app/' });
    const again = await service.signInAgain(HOST, '/');
    if (again.kind !== 'page') throw new Error('expected a page');
    expect(again.page.html).toContain('Koala does not sign people in to Music: it had accounts of its own, so it keeps them and its own login.');
    expect(again.page.html).toContain('<a href="/">Open Music</a>');
  });

  it('refuses on a server that signs nobody in to apps', async () => {
    const { service, code } = await opening(undefined);
    const completed = await service.completeCallback(await code(), HOST, true);
    expect(completed).toMatchObject({ ok: false, status: 503, page: { html: expect.stringContaining('this Koala holds no client of root, so it cannot sign anyone in to an app') as string } });
  });
});

describe('instance edge auth service', () => {
  it('redirects unauthenticated browsers to instance handoff and denies unauthenticated API calls with 401', async () => {
    const { db, service } = setUp();
    await db.infrastructure.saveDeployment(dep());

    expect(await service.checkForwardAuth({
      host: 'odoo-desk.nowrinkles.app',
      uri: '/web?db=main',
      proto: 'https',
      method: 'GET',
      accept: 'text/html',
    })).toEqual({
      kind: 'redirect',
      location: `https://desk.nowrinkles.app${EDGE_START_PATH}?host=odoo-desk.nowrinkles.app&path=%2Fweb%3Fdb%3Dmain`,
    });

    expect(await service.checkForwardAuth({
      host: 'odoo-desk.nowrinkles.app',
      uri: '/api/v1/models',
      proto: 'https',
      method: 'POST',
      accept: 'application/json',
    })).toMatchObject({ kind: 'deny', status: 401 });
  });

  it('completes single-use browser handoff, issues host-locked cookie, verifies live session, and revokes on session end', async () => {
    const { db, service } = setUp();
    await db.infrastructure.saveDeployment(dep());
    const sessions = db.platform.browserSessions();
    const principal = principalOf(OWNER, CLAIMS);
    await new Promise<void>((resolve, reject) => {
      sessions.set('sid-1', {
        cookie: { originalMaxAge: 60_000, expires: new Date(Date.now() + 60_000), path: '/' },
        person: { sub: OWNER.id, email: OWNER.email, claims: principal.claims, tokens: { access: 'a', refresh: 'r', id: 'i' }, accessExp: Date.now() + 60_000, sessionAt: Date.now() },
      } as never, (err) => (err ? reject(err) : resolve()));
    });

    const started = await service.startHandoff({ sessionId: 'sid-1', user: OWNER, principal }, 'odoo-desk.nowrinkles.app', '/web');
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const url = new URL(started.redirectTo);
    expect(`${url.origin}${url.pathname}`).toBe(`https://odoo-desk.nowrinkles.app${EDGE_APP_CALLBACK_PATH}`);
    const code = url.searchParams.get('code');

    const completed = await service.completeCallback(code, 'odoo-desk.nowrinkles.app', true);
    expect(completed.ok).toBe(true);
    if (!('redirectTo' in completed)) throw new Error('the edge did not send them on to the app');
    expect(completed.redirectTo).toBe('/web');
    const cookieHeader = completed.setCookie.split(';')[0]!;

    expect(await service.completeCallback(code, 'odoo-desk.nowrinkles.app', true)).toMatchObject({ ok: false, status: 401 });

    const allowed = await service.checkForwardAuth({
      host: 'odoo-desk.nowrinkles.app',
      uri: '/web',
      proto: 'https',
      method: 'GET',
      accept: 'text/html',
      cookie: cookieHeader,
    });
    expect(allowed).toEqual({
      kind: 'allow',
      headers: {
        'X-Koala-User': OWNER.id,
        'X-Koala-Email': OWNER.email,
        'X-Koala-Name': 'alice',
        'X-Koala-Roles': 'person,operator,instance-owner',
      },
    });

    await db.platform.endBrowserSessions({ sub: OWNER.id });
    const afterSignOut = await service.checkForwardAuth({
      host: 'odoo-desk.nowrinkles.app',
      uri: '/web',
      proto: 'https',
      method: 'GET',
      accept: 'text/html',
      cookie: cookieHeader,
    });
    expect(afterSignOut.kind).toBe('redirect');
  });

  it('lets through to an app someone holding an app claim on it, and refuses someone on the Koala without one', async () => {
    const { db, service } = setUp();
    await db.infrastructure.saveDeployment(dep());
    const sessions = db.platform.browserSessions();
    const held = (sid: string, sub: string, claims: unknown) => new Promise<void>((resolve, reject) => {
      sessions.set(sid, {
        cookie: { originalMaxAge: 60_000, expires: new Date(Date.now() + 60_000), path: '/' },
        person: { sub, email: `${sub}@example.com`, claims, tokens: { access: 'a', refresh: 'r', id: 'i' }, accessExp: Date.now() + 60_000, sessionAt: Date.now() },
      } as never, (err) => (err ? reject(err) : resolve()));
    });
    const member = { id: 'cy', email: 'cy@example.com', emailVerified: true, twoFactorEnabled: false, createdAt: '2026-12-10T00:00:00Z' };
    const memberClaims = [{ role: 'person' as const }, { role: 'collaborator' as const, project: 'p1' }, { role: 'app' as const, app: 'dep-1', as: 'admin' }];
    await held('sid-cy', 'cy', memberClaims);
    const started = await service.startHandoff({ sessionId: 'sid-cy', user: member, principal: { kind: 'person', id: 'cy', claims: memberClaims } }, 'odoo-desk.nowrinkles.app', '/odoo');
    if (!started.ok) throw new Error(`the edge refused someone the app is shared with: ${started.error}`);
    const completed = await service.completeCallback(new URL(started.redirectTo).searchParams.get('code'), 'odoo-desk.nowrinkles.app', true);
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    expect(await service.checkForwardAuth({ host: 'odoo-desk.nowrinkles.app', uri: '/odoo', proto: 'https', method: 'GET', accept: 'text/html', cookie: completed.setCookie.split(';')[0] })).toMatchObject({ kind: 'allow', headers: { 'X-Koala-User': 'cy' } });

    const otherClaims = [{ role: 'person' as const }, { role: 'collaborator' as const, project: 'p2' }, { role: 'app' as const, app: 'dep-2', as: 'admin' }];
    expect(await service.startHandoff({ sessionId: 'sid-dee', user: { ...member, id: 'dee', email: 'dee@example.com' }, principal: { kind: 'person', id: 'dee', claims: otherClaims } }, 'odoo-desk.nowrinkles.app', '/odoo'))
      .toEqual({ ok: false, status: 404, error: 'Deployment not found' });
  });

  it('starts someone on the app\'s project on their way in, and refuses a stranger, someone removed from the project and anyone at an address with no app the same way', async () => {
    const { db, service } = setUp();
    await db.infrastructure.saveDeployment(dep({ gitappProjectId: 'p1' }));
    const person = (id: string, claims: readonly Claim[]) =>
      ({ sessionId: `sid-${id}`, user: { id, email: `${id}@example.com`, emailVerified: true, twoFactorEnabled: false, createdAt: '2026-12-10T00:00:00Z' }, principal: { kind: 'person' as const, id, claims } });
    const onTheProject = person('cy', [{ role: 'person' }, { role: 'collaborator', project: 'p1' }, { role: 'app', app: 'dep-1', as: 'admin' }]);
    expect(await service.startHandoff(onTheProject, 'odoo-desk.nowrinkles.app', '/web/login')).toMatchObject({ ok: true, redirectTo: expect.stringMatching(/^https:\/\/odoo-desk\.nowrinkles\.app\//) as unknown });

    const refused = await service.startHandoff(person('dee', [{ role: 'person' }]), 'odoo-desk.nowrinkles.app', '/web/login');
    expect(refused).toMatchObject({ ok: false });
    expect(await service.startHandoff(person('cy', [{ role: 'person' }, { role: 'collaborator', project: 'p2' }]), 'odoo-desk.nowrinkles.app', '/web/login')).toEqual(refused);
    expect(await service.startHandoff(onTheProject, 'nothing-here.nowrinkles.app', '/web/login')).toEqual(refused);
  });

  it('rejects a valid cookie replayed against a different app host', async () => {
    const { db, service } = setUp();
    await db.infrastructure.saveDeployment(dep({ id: 'dep-1', name: 'app-a', publicHostname: 'a-desk.nowrinkles.app', publicExposureUrl: 'https://a-desk.nowrinkles.app' }));
    await db.infrastructure.saveDeployment(dep({ id: 'dep-2', name: 'app-b', publicHostname: 'b-desk.nowrinkles.app', publicExposureUrl: 'https://b-desk.nowrinkles.app' }));
    const cookie = `__Host-koala_edge=${signEdgeCookie({ sid: 'sid-1', sub: OWNER.id, host: 'a-desk.nowrinkles.app', dep: 'dep-1', at: Date.now() }, SESSION_KEY)}`;

    expect(await service.checkForwardAuth({
      host: 'b-desk.nowrinkles.app',
      uri: '/',
      proto: 'https',
      method: 'GET',
      accept: 'application/json',
      cookie,
    })).toMatchObject({ kind: 'deny', status: 401 });
  });

  it('validates OAuth Bearer tokens scoped to the deployment and rejects revoked clients or users', async () => {
    const check = vi.fn(async () => ({
      clientId: 'app-api-1',
      ownerId: OWNER.id,
      email: OWNER.email,
      name: 'alice',
      deploymentId: 'dep-1',
      claims: principalOf(OWNER, CLAIMS).claims,
      issuedAtMs: Date.parse('2026-12-10T11:55:00Z'),
    }));
    const { db, service } = setUp(check);
    await db.infrastructure.saveDeployment(dep());

    const ok = await service.checkForwardAuth({
      host: 'odoo-desk.nowrinkles.app',
      uri: '/jsonrpc',
      proto: 'https',
      method: 'POST',
      authorization: 'Bearer good-jwt',
    });
    expect(ok).toMatchObject({ kind: 'allow', headers: { 'X-Koala-Email': OWNER.email } });

    await service.recordClientRevocation('app-api-1');
    expect(await service.checkForwardAuth({
      host: 'odoo-desk.nowrinkles.app',
      uri: '/jsonrpc',
      proto: 'https',
      method: 'POST',
      authorization: 'Bearer good-jwt',
    })).toMatchObject({ kind: 'deny', status: 401 });
  });

  it('refuses an app token issued before its owner signed out everywhere, and takes one issued after', async () => {
    let issuedAtMs = Date.parse('2026-12-10T11:55:00Z');
    const check = vi.fn(async () => ({
      clientId: 'app-api-1',
      ownerId: OWNER.id,
      email: OWNER.email,
      name: 'alice',
      deploymentId: 'dep-1',
      claims: principalOf(OWNER, CLAIMS).claims,
      issuedAtMs,
    }));
    const { db, service } = setUp(check);
    await db.infrastructure.saveDeployment(dep());
    const call = () => service.checkForwardAuth({ host: 'odoo-desk.nowrinkles.app', uri: '/jsonrpc', proto: 'https', method: 'POST', authorization: 'Bearer good-jwt' });

    await service.recordUserRevocation({ personId: 'someone-else', because: 'signed-out-everywhere', at: '2026-12-10T11:58:00Z' });
    expect(await call()).toMatchObject({ kind: 'allow' });

    await service.recordUserRevocation({ personId: OWNER.id, because: 'signed-out-everywhere', at: '2026-12-10T11:58:00Z' });
    expect(await call()).toEqual({ kind: 'deny', status: 401, error: 'This token was issued before your sessions were revoked.' });

    issuedAtMs = Date.parse('2026-12-10T11:59:00Z');
    expect(await call()).toMatchObject({ kind: 'allow', headers: { 'X-Koala-Email': OWNER.email } });
  });

  it('allows public opt-in apps without authentication and injects zero identity headers', async () => {
    const { db, service } = setUp();
    await db.infrastructure.saveDeployment(dep({ publicAccess: 'public' }));

    expect(await service.checkForwardAuth({
      host: 'odoo-desk.nowrinkles.app',
      uri: '/',
      proto: 'https',
      method: 'GET',
      accept: 'text/html',
    })).toEqual({ kind: 'allow', headers: {} });
  });

  it('gates .localhost exposures over http with non-Secure cookie and atomic single-use handoff', async () => {
    const { db, service } = setUp();
    await db.infrastructure.saveDeployment(dep({
      isExposedPublicly: false,
      isExposedLocally: true,
      localExposureUrl: 'http://odoo.localhost:8000',
    }));
    await new Promise<void>((resolve, reject) => {
      db.platform.browserSessions().set('sid-local', {
        cookie: { originalMaxAge: 60_000, expires: new Date(Date.now() + 60_000), path: '/' },
        person: { sub: OWNER.id, email: OWNER.email, claims: principalOf(OWNER, CLAIMS).claims, sessionAt: Date.parse('2026-12-10T11:50:00Z') },
      } as never, (err) => (err ? reject(err) : resolve()));
    });

    const first = await service.checkForwardAuth({
      host: 'odoo.localhost:8000',
      uri: '/web',
      proto: 'http',
      method: 'GET',
      accept: 'text/html',
    });
    expect(first).toEqual({
      kind: 'redirect',
      location: 'https://desk.nowrinkles.app/api/edge/start?host=odoo.localhost&path=%2Fweb',
    });

    const handoff = await service.startHandoff({ sessionId: 'sid-local', user: OWNER }, 'odoo.localhost', '/web');
    expect(handoff.ok).toBe(true);
    if (!handoff.ok) return;
    const cbUrl = new URL(handoff.redirectTo);
    expect(cbUrl.origin).toBe('http://odoo.localhost:8000');
    const code = cbUrl.searchParams.get('code');

    const [cb1, cb2] = await Promise.all([
      service.completeCallback(code, 'odoo.localhost:8000', false),
      service.completeCallback(code, 'odoo.localhost:8000', false),
    ]);
    const winner = cb1.ok ? cb1 : cb2;
    const loser = cb1.ok ? cb2 : cb1;
    expect(winner.ok).toBe(true);
    expect(loser.ok).toBe(false);
    if (!winner.ok) return;
    expect(winner.setCookie).toMatch(/^koala_edge=/);
    expect(winner.setCookie).not.toContain('Secure');

    const allowed = await service.checkForwardAuth({
      host: 'odoo.localhost:8000',
      uri: '/web',
      proto: 'http',
      method: 'GET',
      accept: 'text/html',
      cookie: winner.setCookie.split(';')[0],
    });
    expect(allowed.kind).toBe('allow');
  });
});
