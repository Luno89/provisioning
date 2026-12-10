import { describe, expect, it, vi } from 'vitest';
import { principalOf, type DeploymentMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { EDGE_APP_CALLBACK_PATH, EDGE_START_PATH, signEdgeCookie } from '../lib/edge-auth.js';
import { EdgeAuthService } from './EdgeAuthService.js';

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
    edgeAuthSecret: 'shared-edge-token',
    ...over,
  };
}

function setUp(checkAppToken?: ConstructorParameters<typeof EdgeAuthService>[0]['checkAppToken']) {
  const db = memoryDatabase();
  const service = new EdgeAuthService({
    db,
    sessionSecret: SESSION_KEY,
    dataKey: DATA_KEY,
    publicUrl: 'https://desk.nowrinkles.app',
    claims: CLAIMS,
    checkAppToken,
    now: () => Date.parse('2026-12-10T12:00:00Z'),
  });
  return { db, service };
}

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
    if (!completed.ok) return;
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
        'X-Koala-Edge-Token': 'shared-edge-token',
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
    expect(ok).toMatchObject({ kind: 'allow', headers: { 'X-Koala-Email': OWNER.email, 'X-Koala-Edge-Token': 'shared-edge-token' } });

    await service.recordClientRevocation('app-api-1');
    expect(await service.checkForwardAuth({
      host: 'odoo-desk.nowrinkles.app',
      uri: '/jsonrpc',
      proto: 'https',
      method: 'POST',
      authorization: 'Bearer good-jwt',
    })).toMatchObject({ kind: 'deny', status: 401 });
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
});
