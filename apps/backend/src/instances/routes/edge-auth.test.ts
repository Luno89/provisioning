import { describe, expect, it } from 'vitest';
import { generateKey, principalOf, type DeploymentMetadata, type UserMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { routesInProcess } from '../../platform/testing/routes.js';
import { ACCOUNT_APP, saveAccountApp } from '../../infrastructure/testing/account-app.js';
import { EdgeAuthService, type HandOver } from '../services/EdgeAuthService.js';
import { edgeOwner, edgeClaims, signInOwnerSession } from '../testing/edge-people.js';
import { edgeAuthRouter } from './edge-auth.js';

const owner = edgeOwner;
const claims = edgeClaims;

const privateApp: DeploymentMetadata = {
  id: 'dep-odoo',
  name: 'erp',
  appType: 'odoo-project',
  strategy: 'helm',
  clusterId: 'c1',
  namespace: 'erp',
  ownerId: owner.id,
  status: 'running',
  createdAt: '2026-01-01T00:00:00.000Z',
  isExposedPublicly: true,
  publicAccess: 'private',
  publicHostname: 'erp.koala.example.com',
  publicExposureUrl: 'https://erp.koala.example.com',
};

const jsonRpcHeaders = {
  'x-forwarded-host': 'erp.koala.example.com',
  'x-forwarded-uri': '/jsonrpc',
  'x-forwarded-proto': 'https',
  'x-forwarded-method': 'POST',
  accept: 'application/json',
};

const expectAllowedAsOwner = (allowed: { status: number; headers: Record<string, unknown> }) => {
  expect(allowed.status).toBe(200);
  expect(allowed.headers['x-koala-email']).toBe('alice@example.com');
  expect(allowed.headers['x-koala-edge-token']).toBeUndefined();
};

const makeRig = async (signedInUser?: { user: UserMetadata; sid: string }, opening: { appType?: string; handOver?: HandOver } = {}) => {
  const sessionSecret = generateKey();
  const dataKey = generateKey();
  const db = memoryDatabase();
  await db.accounts.saveUser(owner);
  await saveAccountApp(db);
  await db.infrastructure.saveDeployment({ ...privateApp, ...(opening.appType ? { appType: opening.appType } : {}) });

  const ownerPrincipal = principalOf(owner, claims);
  if (signedInUser) {
    await signInOwnerSession(db, signedInUser.sid, signedInUser.user, ownerPrincipal);
  }

  const edgeAuth = new EdgeAuthService({
    db,
    sessionSecret,
    dataKey,
    publicUrl: 'https://koala.example.com',
    claims,
    handOver: opening.handOver,
    appTokens: { checkAppToken: async (token, deploymentId) => {
      if (token === 'valid-jwt' && deploymentId === privateApp.id) {
        return {
          clientId: 'app-client-1',
          deploymentId,
          instanceId: 'inst-1',
          ownerId: owner.id,
          email: owner.email,
          name: 'Alice',
          claims: ownerPrincipal.claims,
          issuedAtMs: Date.now() - 5_000,
        };
      }
      return 'bad token';
    } },
  });

  const router = edgeAuthRouter({
    edgeAuth,
    sessions: { handle: (_req, _res, next) => next() },
    auth: {
      sessionOf: async () => signedInUser
        ? { user: signedInUser.user, principal: principalOf(signedInUser.user, claims), sessionId: signedInUser.sid, sessionAt: Date.now() }
        : undefined,
    },
  });

  return routesInProcess({ prefix: '/api/edge', router: () => router, user: null, open: true });
};

const firstCookie = (headers: Record<string, unknown>): string => {
  const raw = headers['set-cookie'];
  const line = Array.isArray(raw) ? String(raw[0] ?? '') : String(raw ?? '');
  return line.split(';')[0] ?? '';
};

describe('edgeAuthRouter', () => {
  it('refuses an app\'s own request in plain words, never in JSON the app would read as an answer of its own', async () => {
    const client = await makeRig();
    const signedOut = await client.post('/api/edge/auth', {}, { headers: jsonRpcHeaders });
    const noApp = await client.post('/api/edge/auth', {}, { headers: { ...jsonRpcHeaders, 'x-forwarded-host': 'nothing.koala.example.com' } });
    expect([signedOut.status, signedOut.headers['content-type'], signedOut.text]).toEqual([401, 'text/plain; charset=utf-8', 'Sign in through Koala or pass an OAuth Bearer token.']);
    expect(signedOut.headers['www-authenticate']).toBe('Bearer');
    expect([noApp.status, noApp.headers['content-type'], noApp.text]).toEqual([403, 'text/plain; charset=utf-8', 'No exposed app at this host.']);
  });

  it('redirects unauthenticated browser requests, runs handoff, sets cookie, and allows forward_auth', async () => {
    const client = await makeRig({ user: owner, sid: 'sid-1' });

    const denied = await client.get('/api/edge/auth', {
      headers: {
        'x-forwarded-host': 'erp.koala.example.com',
        'x-forwarded-uri': '/web?db=main',
        'x-forwarded-proto': 'https',
        accept: 'text/html',
      },
    });
    expect(denied.status).toBe(302);
    expect(denied.headers['cache-control']).toBe('no-store');
    const startLoc = String(denied.headers.location ?? '');
    expect(startLoc.startsWith('https://koala.example.com/api/edge/start?')).toBe(true);

    const startUrl = new URL(startLoc);
    const handoff = await client.get(`${startUrl.pathname}${startUrl.search}`);
    expect(handoff.status).toBe(302);
    const cbLoc = String(handoff.headers.location ?? '');
    expect(cbLoc.startsWith('https://erp.koala.example.com/.koala/auth/callback?code=')).toBe(true);

    const cbUrl = new URL(cbLoc);
    const cb = await client.get(`/api/edge/callback${cbUrl.search}`, {
      headers: {
        'x-forwarded-host': 'erp.koala.example.com',
        'x-forwarded-proto': 'https',
      },
    });
    expect(cb.status).toBe(302);
    expect(cb.headers.location).toBe('/web?db=main');
    const cookiePair = firstCookie(cb.headers);
    expect(cookiePair.startsWith('__Host-koala_edge=')).toBe(true);

    const allowed = await client.get('/api/edge/auth', {
      headers: {
        'x-forwarded-host': 'erp.koala.example.com',
        'x-forwarded-uri': '/web?db=main',
        'x-forwarded-proto': 'https',
        cookie: cookiePair,
      },
    });
    expectAllowedAsOwner(allowed);
  });

  it('returns 401 with WWW-Authenticate Bearer for unauthenticated API calls and 200 for valid Bearer tokens', async () => {
    const client = await makeRig();

    const denied = await client.post('/api/edge/auth', {}, {
      headers: jsonRpcHeaders,
    });
    expect(denied.status).toBe(401);
    expect(denied.headers['www-authenticate']).toBe('Bearer');

    const allowed = await client.post('/api/edge/auth', {}, {
      headers: {
        ...jsonRpcHeaders,
        authorization: 'Bearer valid-jwt',
      },
    });
    expectAllowedAsOwner(allowed);
  });

  it('answers an app\'s own address with the page that hands the session over, with its headers and the edge cookie, and with why when it cannot, without one', async () => {
    const reached = { 'x-forwarded-host': 'erp.koala.example.com', 'x-forwarded-proto': 'https' };
    const arrived = async (handOver: HandOver) => {
      const client = await makeRig({ user: owner, sid: 'sid-1' }, { appType: ACCOUNT_APP, handOver });
      const again = await client.get('/api/edge/again?path=%2Fapp%2F', { headers: reached });
      expect(again.status).toBe(302);
      const start = new URL(String(again.headers.location));
      expect(`${start.origin}${start.pathname}`).toBe('https://koala.example.com/api/edge/start');
      const started = await client.get(`${start.pathname}${start.search}`);
      return client.get(`/api/edge/callback${new URL(String(started.headers.location)).search}`, { headers: reached });
    };
    const page = await arrived(async () => ({ set: { token: 'a-session' }, clear: [] }));
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.headers['content-security-policy']).toMatch(/^default-src 'none'; script-src 'nonce-/);
    expect(page.headers['cache-control']).toBe('no-store');
    expect(firstCookie(page.headers)).toMatch(/^__Host-koala_edge=/);
    expect(page.text).toContain('a-session');

    const refused = await arrived(async () => { throw new Error('its machine is off'); });
    expect(refused.status).toBe(503);
    expect(refused.headers['set-cookie']).toBeUndefined();
    expect(refused.text).toContain('its machine is off');
  });

  it('redirects signed-out browsers from /api/edge/start to root OIDC sign-in with next', async () => {
    const client = await makeRig();

    const res = await client.get('/api/edge/start?host=erp.koala.example.com&path=%2Fweb');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(
      '/api/auth/oidc/start?next=%2Fapi%2Fedge%2Fstart%3Fhost%3Derp.koala.example.com%26path%3D%252Fweb',
    );
  });
});
