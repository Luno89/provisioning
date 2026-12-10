import { describe, expect, it } from 'vitest';
import { generateKey, principalOf, type DeploymentMetadata, type UserMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { routesInProcess } from '../../platform/testing/routes.js';
import { EdgeAuthService } from '../services/EdgeAuthService.js';
import { edgeAuthRouter } from './edge-auth.js';

const owner: UserMetadata = {
  id: 'owner-1',
  email: 'alice@example.com',
  emailVerified: true,
  passwordHash: '',
  roles: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  twoFactorEnabled: false,
};

const claims = { role: 'instance' as const, instanceOwnerId: owner.id };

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
  edgeAuthSecret: 'edge-token-secret',
};

const makeRig = async (signedInUser?: { user: UserMetadata; sid: string }) => {
  const sessionSecret = generateKey();
  const dataKey = generateKey();
  const db = memoryDatabase();
  await db.accounts.saveUser(owner);
  await db.infrastructure.saveDeployment(privateApp);

  const ownerPrincipal = principalOf(owner, claims);
  if (signedInUser) {
    await new Promise<void>((resolve, reject) => {
      db.platform.browserSessions().set(signedInUser.sid, {
        cookie: { originalMaxAge: 60_000, expires: new Date(Date.now() + 60_000), path: '/' },
        person: {
          sub: signedInUser.user.id,
          email: signedInUser.user.email,
          claims: ownerPrincipal.claims,
          tokens: { access: 'a', refresh: 'r', id: 'i' },
          accessExp: Date.now() + 60_000,
          sessionAt: Date.now(),
        },
      } as never, (err) => (err ? reject(err) : resolve()));
    });
  }

  const edgeAuth = new EdgeAuthService({
    db,
    sessionSecret,
    dataKey,
    publicUrl: 'https://koala.example.com',
    claims,
    checkAppToken: async (token, deploymentId) => {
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
    },
  });

  const router = edgeAuthRouter({
    edgeAuth,
    sessions: { handle: (_req, _res, next) => next() },
    auth: {
      sessionOf: async () => signedInUser
        ? { user: signedInUser.user, sessionId: signedInUser.sid, sessionAt: Date.now() }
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
    expect(allowed.status).toBe(200);
    expect(allowed.headers['x-koala-email']).toBe('alice@example.com');
    expect(allowed.headers['x-koala-edge-token']).toBe('edge-token-secret');
  });

  it('returns 401 with WWW-Authenticate Bearer for unauthenticated API calls and 200 for valid Bearer tokens', async () => {
    const client = await makeRig();

    const denied = await client.post('/api/edge/auth', {}, {
      headers: {
        'x-forwarded-host': 'erp.koala.example.com',
        'x-forwarded-uri': '/jsonrpc',
        'x-forwarded-proto': 'https',
        'x-forwarded-method': 'POST',
        accept: 'application/json',
      },
    });
    expect(denied.status).toBe(401);
    expect(denied.headers['www-authenticate']).toBe('Bearer');

    const allowed = await client.post('/api/edge/auth', {}, {
      headers: {
        'x-forwarded-host': 'erp.koala.example.com',
        'x-forwarded-uri': '/jsonrpc',
        'x-forwarded-proto': 'https',
        'x-forwarded-method': 'POST',
        accept: 'application/json',
        authorization: 'Bearer valid-jwt',
      },
    });
    expect(allowed.status).toBe(200);
    expect(allowed.headers['x-koala-email']).toBe('alice@example.com');
    expect(allowed.headers['x-koala-edge-token']).toBe('edge-token-secret');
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
