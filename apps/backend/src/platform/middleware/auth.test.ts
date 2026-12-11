import { describe, expect, it } from 'vitest';
import express, { type Request, type Response } from 'express';
import { createAuth } from './auth.js';
import { BrowserSessions } from '../services/BrowserSessions.js';
import { memoryDatabase } from '../testing/memory-database.js';
import { fakeCall } from '../testing/fake-call.js';
import { rootAuthOver } from '../testing/root-auth.js';
import { openRoutesOf } from '../../open-routes.js';
import { serveInProcess } from '../../instances/testing/serve-in-process.js';

describe('the session guard, when what it asks fails', () => {
  it('hands the failure on to the error responder rather than leaving the request unanswered', async () => {
    const failure = new Error('root could not be reached to check the token');
    const db = memoryDatabase();
    const sessions = new BrowserSessions({ store: db.platform, secret: 'k', securedFor: () => false });
    const auth = createAuth({
      db, publicUrl: 'http://localhost:3001', role: 'instance', open: [],
      throughRoot: { sessions, signIn: { fresh: () => { throw new Error('no one is signed in here'); }, end: () => { throw new Error('no one is signed in here'); } } },
      bearer: () => Promise.reject(failure),
    });
    const req = { method: 'GET', url: '/anything', path: '/anything', originalUrl: '/api/anything', baseUrl: '/api', headers: { authorization: 'Bearer from-a-machine' } } as unknown as Request;
    const res = {} as Response;
    const handed = new Promise<unknown>((resolve, reject) => {
      Promise.resolve(auth.requireAuth(req, res, resolve)).catch(reject);
    });
    await expect(handed).resolves.toBe(failure);
  });
});

describe('requireAdmin', () => {
  const { auth } = rootAuthOver(memoryDatabase(), { open: openRoutesOf('root') });

  it('refuses a signed-in non-admin with 403, not 401', async () => {
    const c = fakeCall();
    (c.req as unknown as { principal: unknown }).principal = auth.principalFor({ id: 'u1' });
    auth.requireOperator('administer')(c.req, c.res, c.next);
    expect(c.result().statusCode).toBe(403);
  });

  it('refuses when there is no user at all', async () => {
    const c = fakeCall();
    auth.requireOperator('administer')(c.req, c.res, c.next);
    expect(c.result().statusCode).toBe(403);
  });

  it('admits an admin', async () => {
    const c = fakeCall();
    (c.req as unknown as { principal: unknown }).principal = auth.principalFor({ id: 'u1', roles: ['operator' as const] });
    auth.requireOperator('administer')(c.req, c.res, c.next);
    expect(c.result().nexted).toBe(true);
  });
});

describe('who asks for what root tells only its operator', () => {
  it('is nobody without a session, someone when signed in, and the operator when they hold the operator\'s claim', async () => {
    const db = memoryDatabase();
    await db.accounts.saveUser({ id: 'u1', email: 'u1@example.com', createdAt: '2026-12-01T00:00:00.000Z' } as never);
    await db.accounts.saveUser({ id: 'op', email: 'op@example.com', roles: ['operator'], createdAt: '2026-12-01T00:00:00.000Z' } as never);
    const world = rootAuthOver(db, { open: openRoutesOf('root') });
    const app = express();
    world.mount(app);
    app.get('/asker', (req, res, next) => { world.auth.askerOf(req, 'administer').then((asker) => res.json({ asker }), next); });
    const asker = async (cookie?: string) => (await (await serveInProcess(app, new globalThis.Request('http://koala.test/asker', { headers: cookie ? { cookie } : {} }))).json() as { asker: string }).asker;
    expect(await asker()).toBe('nobody');
    expect(await asker((await world.signedIn('u1')).cookie)).toBe('someone');
    expect(await asker((await world.signedIn('op')).cookie)).toBe('operator');
  });
});
