import { describe, expect, it } from 'vitest';
import express, { type Request, type Response } from 'express';
import { createAuth } from './auth.js';
import { BrowserSessions } from '../services/BrowserSessions.js';
import { memoryDatabase } from '../testing/memory-database.js';
import { fakeCall } from '../testing/fake-call.js';
import { rootAuthOver } from '../testing/root-auth.js';
import { openRoutesOf } from '../../open-routes.js';
import { serveInProcess } from '../../instances/testing/serve-in-process.js';
import { inviteCodeHash } from '../lib/invite-codes.js';
import type { BearerSignIn } from '../lib/permissions.js';

describe('the session guard, when what it asks fails', () => {
  it('hands the failure on to the error responder rather than leaving the request unanswered', async () => {
    const failure = new Error('root could not be reached to check the token');
    const db = memoryDatabase();
    const sessions = new BrowserSessions({ store: db.platform, secret: 'k', securedFor: () => false });
    const auth = createAuth({
      db, publicUrl: 'http://localhost:3001', role: 'instance', open: [],
      throughRoot: { sessions, signIn: { due: () => { throw new Error('no one is signed in here'); }, renew: () => { throw new Error('no one is signed in here'); }, end: () => { throw new Error('no one is signed in here'); } } },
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

describe('who a token presented to a Koala is from', () => {
  const user = { id: 'bo', email: 'bo@example.com', emailVerified: true, twoFactorEnabled: false, createdAt: '2026-12-01T00:00:00.000Z' };
  const principal = { kind: 'person' as const, id: 'bo', claims: [{ role: 'person' as const }] };
  const answers: Record<string, BearerSignIn> = {
    cli: { user, principal, live: { id: 'token-1', at: 1_000, until: 301_000 } },
    run: { user, principal },
    old: { refused: 'This token was issued before your sessions were revoked.' },
    root: { forbidden: 'the CLI cannot do that at root' },
  };
  const guard = () => {
    const noOne = () => { throw new Error('no one is signed in with a cookie here'); };
    const sessions = new BrowserSessions({ store: memoryDatabase().platform, secret: 'k', securedFor: () => false });
    return createAuth({ db: memoryDatabase(), publicUrl: 'http://localhost:3001', role: 'instance', open: [], throughRoot: { sessions, signIn: { due: noOne, renew: noOne, end: noOne } }, bearer: async (token) => answers[token]! });
  };
  const handshake = (headers: Record<string, string> = {}) => ({ method: 'GET', url: '/socket.io/?EIO=4', headers }) as unknown as Request;

  it('signs a live connection in with the CLI\'s token, for as long as the token lasts', async () => {
    expect(await guard().sessionOf(handshake(), 'cli')).toEqual({ user, principal, sessionId: 'token-1', sessionAt: 1_000, until: 301_000 });
  });

  it('opens no live connection for a run\'s token, nor for one that is refused, saying why', async () => {
    expect(await guard().sessionOf(handshake(), 'run')).toEqual({ refused: 'this token opens no live connection' });
    expect(await guard().sessionOf(handshake(), 'old')).toEqual(answers.old);
    expect(await guard().sessionOf(handshake(), 'root')).toEqual(answers.root);
  });

  it('takes no token a caller did not hand it, so an app behind a Koala\'s sign-in is opened by the browser\'s session alone', async () => {
    expect(await guard().sessionOf(handshake({ authorization: 'Bearer cli' }))).toBeUndefined();
    expect(await guard().sessionOf(handshake(), undefined)).toBeUndefined();
  });

  it('answers a request the same way: signed in as the person, with no browser session, or refused in the same words', async () => {
    const app = express();
    app.use(guard().requireAuth);
    app.get('/me', (req, res) => { const { user: who, sessionId } = req as unknown as { user: { id: string }; sessionId?: string }; res.json({ id: who.id, sessionId: sessionId ?? null }); });
    const asked = async (token?: string) => {
      const answer = await serveInProcess(app, new globalThis.Request('http://koala.test/me', { headers: token ? { authorization: `Bearer ${token}` } : {} }));
      return [answer.status, await answer.json() as unknown];
    };
    expect(await asked('cli')).toEqual([200, { id: 'bo', sessionId: null }]);
    expect(await asked('run')).toEqual([200, { id: 'bo', sessionId: null }]);
    expect(await asked('old')).toEqual([401, { error: 'Unauthorized: This token was issued before your sessions were revoked.' }]);
    expect(await asked('root')).toEqual([403, { error: 'the CLI cannot do that at root' }]);
    expect(await asked()).toEqual([401, { error: 'Unauthorized: Session missing' }]);
  });
});

describe('a sign-up that spends a project invite', () => {
  it('tells the project\'s Koala who is on it changed, and tells no Koala of an invite to root alone', async () => {
    const db = memoryDatabase();
    const changes: unknown[] = [];
    const { auth } = rootAuthOver(db, { open: openRoutesOf('root'), peopleChanged: (change) => changes.push(change) });
    const made = { createdBy: 'ann', createdAt: '2026-12-18T10:00:00.000Z', expiresAt: '2030-01-01T00:00:00.000Z' };
    await db.accounts.saveInvite({ ...made, id: 'i1', codeHash: inviteCodeHash('code-1'), email: 'cy@example.com', project: { instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', role: 'collaborator' } });
    await db.accounts.saveInvite({ ...made, id: 'i2', codeHash: inviteCodeHash('code-2'), email: 'dee@example.com' });
    expect(await auth.claimHeldInvite(inviteCodeHash('code-1'), 'cy', 'cy@example.com')).toBeNull();
    expect(await auth.claimHeldInvite(inviteCodeHash('code-2'), 'dee', 'dee@example.com')).toBeNull();
    expect(await auth.claimHeldInvite(inviteCodeHash('code-1'), 'eve', 'cy@example.com')).toBe('This invite code has already been used');
    expect(changes).toEqual([{ instanceId: 'inst-ann', projectId: 'p1', people: ['cy'] }]);
  });
});

describe('a sign-up that spends an invite to one app', () => {
  it('tells the app\'s Koala, so its owner sees the invite taken, and tells it nothing when the invite is refused', async () => {
    const db = memoryDatabase();
    const changes: unknown[] = [];
    const { auth } = rootAuthOver(db, { open: openRoutesOf('root'), peopleChanged: (change) => changes.push(change) });
    await db.accounts.saveInvite({ id: 'i1', codeHash: inviteCodeHash('code-1'), createdBy: 'ann', createdAt: '2026-12-18T10:00:00.000Z', expiresAt: '2030-01-01T00:00:00.000Z', email: 'cy@example.com', app: { instanceId: 'inst-ann', app: 'dep-books', name: 'Books', as: 'user' } });
    expect(await auth.claimHeldInvite(inviteCodeHash('code-1'), 'eve', 'eve@example.com')).toBe('This invite is for cy@example.com; sign up with that address');
    expect(changes).toEqual([]);
    expect(await auth.claimHeldInvite(inviteCodeHash('code-1'), 'cy', 'cy@example.com')).toBeNull();
    expect(await db.accounts.shares({ personId: 'cy' })).toMatchObject([{ to: { kind: 'app', id: 'dep-books' }, as: 'user' }]);
    expect(changes).toEqual([{ instanceId: 'inst-ann', app: 'dep-books', people: ['cy'] }]);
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
