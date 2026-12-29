import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { Router } from 'express';
import { BrowserSessions } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { PERSON, routesInProcess } from '../../platform/testing/routes.js';
import { signInRouter, type RootClientRouterDeps } from './sign-in.js';
import type { RootSignIn } from '../services/RootSignIn.js';
import type { IdentityService } from '../services/IdentityService.js';

type SignIn = Pick<RootSignIn, 'start' | 'callback' | 'backchannel'>;

const prefix = '/api/auth';
const on = (router: Router) => routesInProcess({ prefix, router: () => router, user: null, open: true });

const started = { verifier: 'v', state: 's', nonce: 'n' };
const person = { sub: 'u1', email: 'u1@example.com', claims: [{ role: 'person' as const }], sessionAt: 1, accessExp: 2, tokens: { access: 'a', refresh: 'r', id: 'i' } };

function rig(over: { removalUrl?: string | undefined; confirmations?: RootClientRouterDeps['confirmations'] } = {}) {
  const signIn = mock<SignIn>();
  const identity = mock<Pick<IdentityService, 'rootPageUrl'>>();
  identity.rootPageUrl.mockImplementation((page) => (over.removalUrl ? over.removalUrl.replace('remove-account', page) : undefined));
  const db = memoryDatabase();
  const sessions = new BrowserSessions({ store: db.platform, secret: 'sign-in-routes-key', securedFor: () => false });
  const router = signInRouter({ signIn, sessions, identity, publicUrl: 'https://instance.example.com', confirmations: over.confirmations });
  return { signIn, identity, router, db };
}

const cookieOf = (answer: { headers: Record<string, unknown> }) => String(answer.headers['set-cookie']).split(';')[0]!;

describe('signing in on an instance through root', () => {
  it('points the browser at the instance\'s own start', async () => {
    expect((await (await on(rig().router)).get(`${prefix}/sign-in`)).data).toEqual({ url: '/api/auth/oidc/start' });
  });

  it('points the browser at root for removing an account, or at nothing', async () => {
    expect((await (await on(rig({ removalUrl: 'https://app.example.com/#/remove-account' }).router)).get(`${prefix}/account-removal`)).data).toEqual({ url: 'https://app.example.com/#/remove-account' });
    expect((await (await on(rig().router)).get(`${prefix}/account-removal`)).data).toEqual({ url: null });
  });

  it('points the browser at root for the projects its person is on, or at nothing', async () => {
    expect((await (await on(rig({ removalUrl: 'https://app.example.com/#/remove-account' }).router)).get(`${prefix}/projects-on`)).data).toEqual({ url: 'https://app.example.com/#/projects-on' });
    expect((await (await on(rig().router)).get(`${prefix}/projects-on`)).data).toEqual({ url: null });
  });

  it('points the browser at root for the person\'s own account and its security, or at nothing', async () => {
    expect((await (await on(rig({ removalUrl: 'https://app.example.com/#/remove-account' }).router)).get(`${prefix}/account-page`)).data).toEqual({ url: 'https://app.example.com/#/account' });
    expect((await (await on(rig().router)).get(`${prefix}/account-page`)).data).toEqual({ url: null });
  });

  it('sends the person to root, keeping what began the sign-in on the server under the browser\'s session id', async () => {
    const { signIn, router } = rig();
    signIn.start.calledWith('/chat').mockResolvedValue({ url: 'https://app.example.com/oidc/auth?x=1', started });
    const answer = await (await on(router)).get(`${prefix}/oidc/start?next=%2Fchat`);
    expect(answer.status).toBe(302);
    expect(answer.headers.location).toBe('https://app.example.com/oidc/auth?x=1');
    expect(answer.headers['cache-control']).toBe('no-store');
    const cookie = String(answer.headers['set-cookie']);
    expect(cookie).toMatch(/^koala_sid=s%3A/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).not.toContain('verifier');
  });

  it('finishes the sign-in with what it kept, holds the person under a new session id and lands where the person was going', async () => {
    const { signIn, router } = rig();
    signIn.start.mockResolvedValue({ url: 'https://app.example.com/oidc/auth', started });
    signIn.callback.mockResolvedValue({ ok: true, person, next: '/projects' });
    const routes = await on(router);
    const begun = cookieOf(await routes.get(`${prefix}/oidc/start`));
    const answer = await routes.get(`${prefix}/oidc/callback?code=c&state=s`, { headers: { cookie: begun } });
    expect([answer.status, answer.headers.location]).toEqual([302, '/#/projects']);
    expect(signIn.callback).toHaveBeenCalledWith(new URL('https://instance.example.com/api/auth/oidc/callback?code=c&state=s'), started, undefined);
    expect(cookieOf(answer)).not.toBe(begun);
  });

  it('starts a sign-in again to confirm only where it can take one, and only for a browser signed in here', async () => {
    const plain = rig();
    expect((await (await on(plain.router)).get(`${prefix}/oidc/start?confirm=1`)).status).toBe(404);
    expect(plain.signIn.start).not.toHaveBeenCalled();
    const { signIn, router } = rig({ confirmations: { rootSignInProof: async () => ({ proof: 'p', until: 1 }) } });
    const nobody = await (await on(router)).get(`${prefix}/oidc/start?confirm=1`);
    expect([nobody.status, nobody.data]).toEqual([401, { error: 'Sign in first; a fresh sign-in confirms only for the person signed in here' }]);
    expect(signIn.start).not.toHaveBeenCalled();
  });

  it('takes a sign-in again as a proof held in the same session, for the person signed in, and lands where the person was', async () => {
    const minted: string[] = [];
    const { signIn, router, db } = rig({ confirmations: { rootSignInProof: async (personId) => { minted.push(personId); return { proof: 'the-proof', until: 9 }; } } });
    signIn.start.mockImplementation(async (_next, confirming) => ({ url: 'https://app.example.com/oidc/auth', started: confirming ? { ...started, confirming: 5 } : started }));
    signIn.callback.mockResolvedValueOnce({ ok: true, person }).mockResolvedValueOnce({ ok: true, person, confirming: true, next: '/infrastructure' });
    const routes = await on(router);
    const begun = cookieOf(await routes.get(`${prefix}/oidc/start`));
    const held = cookieOf(await routes.get(`${prefix}/oidc/callback?code=c&state=s`, { headers: { cookie: begun } }));
    expect((await routes.get(`${prefix}/oidc/start?confirm=1&next=%2Finfrastructure`, { headers: { cookie: held } })).status).toBe(302);
    expect(signIn.start).toHaveBeenLastCalledWith('/infrastructure', true);
    const back = await routes.get(`${prefix}/oidc/callback?code=d&state=s`, { headers: { cookie: held } });
    expect([back.status, back.headers.location]).toEqual([302, '/#/infrastructure']);
    expect(signIn.callback).toHaveBeenLastCalledWith(expect.any(URL), { ...started, confirming: 5 }, expect.objectContaining({ sub: 'u1' }));
    expect(minted).toEqual(['u1']);
    const sid = /^koala_sid=s%3A([^.]+)\./.exec(held)![1]!;
    const session = await new Promise<{ confirmation?: unknown; signingIn?: unknown } | undefined>((resolve, reject) => {
      db.platform.browserSessions().get(sid, (err, found) => (err ? reject(err as Error) : resolve(found ?? undefined)));
    });
    expect(session?.confirmation).toEqual({ proof: 'the-proof', until: 9 });
    expect(session?.signingIn).toBeUndefined();
  });

  it('lands on the front page, which knows where each person goes, when they named none', async () => {
    const { signIn, router } = rig();
    signIn.callback.mockResolvedValue({ ok: true, person });
    expect((await (await on(router)).get(`${prefix}/oidc/callback`)).headers.location).toBe('/#/');
  });

  it('redirects directly to /api/edge/start when sign-in began from an edge-gated app', async () => {
    const { signIn, router } = rig();
    signIn.callback.mockResolvedValue({ ok: true, person, next: '/api/edge/start?host=erp.example.com&path=%2Fweb' });
    expect((await (await on(router)).get(`${prefix}/oidc/callback`)).headers.location).toBe('/api/edge/start?host=erp.example.com&path=%2Fweb');
  });

  it('says in a page, with the reason escaped, why root\'s answer was refused, and holds no one', async () => {
    const { signIn, router } = rig();
    signIn.callback.mockResolvedValue({ ok: false, status: 403, error: 'this instance belongs to <someone> else & "more"' });
    const answer = await (await on(router)).get(`${prefix}/oidc/callback`);
    expect(answer.status).toBe(403);
    expect(String(answer.headers['content-type'])).toContain('text/html');
    expect(answer.text).toContain('Koala could not sign you in: this instance belongs to &#60;someone&#62; else &#38; &#34;more&#34;');
    expect(answer.text).toContain('href="/api/auth/oidc/start"');
  });

  it('sends a person root refused here, as on none of this Koala\'s projects, to root\'s list of the projects they are on, saying so', async () => {
    const { signIn, router } = rig({ removalUrl: 'https://app.example.com/#/remove-account' });
    signIn.callback.mockResolvedValue({ ok: false, status: 403, error: 'this instance belongs to someone else', notOnThisKoala: true });
    const answer = await (await on(router)).get(`${prefix}/oidc/callback?error=access_denied`);
    expect([answer.status, answer.headers.location, answer.headers['cache-control']]).toEqual([302, 'https://app.example.com/#/projects-on?refused=1', 'no-store']);
  });

  it('takes root\'s logout token, and refuses one that is not', async () => {
    const { signIn, router } = rig();
    signIn.backchannel.calledWith('good').mockResolvedValue({ ok: true });
    signIn.backchannel.calledWith('bad').mockResolvedValue({ ok: false, error: 'that is not a logout token' });
    const taken = await (await on(router)).post(`${prefix}/oidc/backchannel-logout`, undefined, { headers: { 'content-type': 'application/x-www-form-urlencoded' }, raw: 'logout_token=good' });
    expect([taken.status, taken.headers['cache-control']]).toEqual([200, 'no-store']);
    const refused = await (await on(router)).post(`${prefix}/oidc/backchannel-logout`, undefined, { headers: { 'content-type': 'application/x-www-form-urlencoded' }, raw: 'logout_token=bad' });
    expect([refused.status, refused.data]).toEqual([400, { error: 'invalid_request', error_description: 'that is not a logout token' }]);
  });

  it('lists sessions only to a signed-in browser, never to a run\'s bearer, which holds none', async () => {
    const { router } = rig();
    const asBearer = await routesInProcess({ prefix, router: () => router, user: PERSON });
    const refused = await asBearer.get(`${prefix}/sessions`);
    expect([refused.status, refused.data]).toEqual([403, { error: 'Only a signed-in browser lists its sessions.' }]);
  });
});
