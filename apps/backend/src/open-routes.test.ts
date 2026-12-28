import { describe, expect, it } from 'vitest';
import type { Request, Router } from 'express';
import { instancesRouter } from './instances/routes/instances.js';
import { PERSON, routesInProcess } from './platform/testing/routes.js';
import { JOIN_PROGRESS_PATH } from '@koala/engine-core/machine-join';
import { KOALA_INSTALL_FOLLOW_PATH, koalaInstallProgressPath } from '@koala/engine-core/koala-install';
import { createAuth } from './platform/middleware/auth.js';
import { BrowserSessions } from './platform/services/BrowserSessions.js';
import { AccessRevocations } from './platform/services/AccessRevocations.js';
import { memoryDatabase } from './platform/testing/memory-database.js';
import { openRoutesOf } from './open-routes.js';
import { guardedBy } from './platform/testing/guarded.js';

const underApi = (path: string): string => {
  if (!path.startsWith('/api/')) throw new Error(`${path} is not under /api, where root's guard stands`);
  return path.slice('/api'.length);
};

async function guarded(role: 'root' | 'instance', method: string, path: string) {
  const req = { method, url: underApi(path), path: underApi(path), originalUrl: path, baseUrl: '/api', headers: { authorization: 'Bearer from-the-machine' } } as unknown as Request;
  const db = memoryDatabase();
  const sessions = new BrowserSessions({ store: db.platform, secret: 'k', securedFor: () => false });
  const auth = createAuth({
    db, publicUrl: 'http://localhost:3001', role, open: openRoutesOf(role),
    throughRoot: { sessions, signIn: { due: () => { throw new Error('no one is signed in here'); }, renew: () => { throw new Error('no one is signed in here'); }, end: () => { throw new Error('no one is signed in here'); } } },
    ...(role === 'root' ? { revocations: new AccessRevocations(), peopleChanged: () => undefined } : {}),
  });
  return guardedBy(auth.requireAuth, req);
}

describe('a person\'s removal on root, once they are signed out everywhere', () => {
  it('shows its progress past root\'s session guard, and keeps what it would take behind it', async () => {
    expect(await guarded('root', 'GET', '/api/account/removal/progress')).toEqual({ statusCode: 0, body: undefined, nexted: true });
    expect((await guarded('root', 'GET', '/api/account/removal')).statusCode).toBe(401);
    expect((await guarded('instance', 'GET', '/api/account/removal/progress')).statusCode).toBe(401);
  });
});

interface RouteOf { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; path: string; at: string }

const OPEN_TO_ANYONE = ['/chart.tgz', '/chart/:file'];

const routesOf = (router: Router): RouteOf[] =>
  (router.stack as unknown as Array<{ route?: { path: string; methods: Record<string, boolean> } }>).flatMap(({ route }) =>
    (route ? Object.keys(route.methods).map((method) => ({ method: method.toUpperCase() as RouteOf['method'], path: route.path, at: `/api/instances${route.path.replace(/:\w+/g, 'some-id')}` })) : []));

describe('the routes a person\'s Koala calls on root with its service token', () => {
  const askedOf = (answer: () => unknown, calls: unknown[][]): never =>
    new Proxy({}, { get: (_target, name) => (name === 'then' ? undefined : async (...given: unknown[]) => { calls.push(given); return answer(); }) }) as never;

  async function everyRoute() {
    const credentialed: unknown[][] = [];
    const past: unknown[][] = [];
    const beyond = askedOf(() => { throw new Error('a route went on past a credential root refused'); }, past);
    const router = instancesRouter({
      instances: askedOf(() => ({ ok: false, status: 401, error: 'unknown instance or credential' }), credentialed),
      chart: async () => { throw new Error('no chart here'); },
      mail: beyond, ownerRemoval: beyond, appClients: beyond, people: beyond, dependencies: beyond,
    });
    const served = await routesInProcess({ prefix: '/api/instances', router: () => router, user: PERSON });
    const seen: Array<RouteOf & { asKoala: boolean; status: number }> = [];
    for (const route of routesOf(router).filter(({ path }) => !OPEN_TO_ANYONE.includes(path))) {
      credentialed.length = 0;
      const { status } = await served.request(route.method, route.at, { headers: { 'x-instance-id': 'inst-1', authorization: 'Bearer its-token' }, ...(route.method === 'GET' ? {} : { body: {} }) });
      seen.push({ ...route, status, asKoala: credentialed.some(([id, credential]) => id === 'inst-1' && credential === 'its-token') });
    }
    return { seen, past };
  }

  it('all reach their route past root\'s session guard, and no route a signed-in person uses does', async () => {
    const { seen } = await everyRoute();
    expect(seen.filter(({ asKoala }) => asKoala).map(({ path }) => path)).toContain('/apps/:app/people');
    const wrong: string[] = [];
    for (const { method, path, at, asKoala } of seen) {
      if ((await guarded('root', method, at)).nexted !== asKoala) wrong.push(`${method} ${path} is ${asKoala ? 'shut to the Koala that calls it' : 'open to anyone'}`);
    }
    expect(wrong).toEqual([]);
  });

  it('each refuse a token root does not take, before doing anything it asks', async () => {
    const { seen, past } = await everyRoute();
    expect(seen.filter(({ asKoala, status }) => asKoala && status !== 401)).toEqual([]);
    expect(past).toEqual([]);
  });
});

describe('the routes a machine calls on root with its own credential', () => {
  it('reach their route past root\'s session guard, which a machine has no cookie for', async () => {
    for (const [method, path] of [
      ['POST', JOIN_PROGRESS_PATH],
      ['POST', koalaInstallProgressPath('install-1')],
      ['GET', KOALA_INSTALL_FOLLOW_PATH],
    ] as const) {
      expect(await guarded('root', method, path), `${method} ${path}`).toEqual({ statusCode: 0, body: undefined, nexted: true });
    }
  });
});
