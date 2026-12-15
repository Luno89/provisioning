import { describe, it, expect } from 'vitest';
import axios from 'axios';
import { mountRouter, TEST_USER } from '../../platform/routes/test-harness.js';
import { identityRouter } from './identity.js';
import { IdentityService } from '../services/IdentityService.js';
import { generateIdentityKey, identityKeysFrom, publicKeyPem } from '../lib/identity-token.js';

const signing = identityKeysFrom(generateIdentityKey());
const quiet = { validateStatus: () => true, maxRedirects: 0 };

describe('root\'s identity routes', () => {
  it('publishes its public key, tells a signed-in owner their instance has not named its sign-in key, and once it has sends them to its own sign-in', async () => {
    let identity: IdentityService | undefined;
    const h = await mountRouter({
      prefix: '/api/identity',
      router: (db) => {
        identity = new IdentityService({ role: 'root', signing }, db);
        return identityRouter({ servesTenants: false, accounts: { identity, signedIn: async (req) => (req.headers.cookie?.includes('session=ok') ? TEST_USER : undefined), reachOf: async (instanceId) => (await db.instances.getWatch(instanceId))?.reach } });
      },
    });

    const keys = await axios.get<{ keys: unknown }>(h.url('/api/identity/keys'));
    expect(keys.data.keys).toEqual([{ kid: signing.kid, publicKey: publicKeyPem(signing.publicKey) }]);

    const signedOut = await axios.get(h.url('/api/identity/go'), quiet);
    expect([signedOut.status, signedOut.headers.location]).toEqual([302, '/']);
    const signedIn = { ...quiet, headers: { Cookie: 'session=ok' } };
    expect((await axios.get(h.url('/api/identity/go'), signedIn)).status).toBe(404);
    await h.db.instances.saveInstance({ id: 'inst-test', ownerId: TEST_USER.id, url: 'https://test.example.com', createdAt: 'x', updatedAt: 'x' });

    expect((await axios.get(h.url('/api/identity/instance'))).data).toEqual({ instance: { id: 'inst-test', url: 'https://test.example.com', signInWaiting: 'your Koala has not registered at root yet; it does so as it starts, with the code root gave it when it was put on your machine' }, servesTenants: false });
    const waiting = await axios.get(h.url('/api/identity/go'), signedIn);
    expect([waiting.status, waiting.data, waiting.headers.location]).toEqual([409, { error: 'your Koala has not registered at root yet; it does so as it starts, with the code root gave it when it was put on your machine' }, undefined]);

    await h.db.instances.saveSignInKey('inst-test', { jwk: { kty: 'OKP', crv: 'Ed25519', x: 'x', kid: 'k' }, since: '2026-10-29T00:00:00.000Z' });
    expect((await axios.get(h.url('/api/identity/instance'))).data).toEqual({ instance: { id: 'inst-test', url: 'https://test.example.com' }, servesTenants: false });
    await h.db.instances.saveReach({ id: 'inst-test', ownerId: TEST_USER.id }, { reachable: false, unreachableSince: '2026-10-29T10:00:00.000Z' });
    expect((await axios.get<{ instance: unknown }>(h.url('/api/identity/instance'))).data.instance, 'root sends no one on to a Koala that does not answer, before or after it tells the owner').toEqual({ id: 'inst-test', url: 'https://test.example.com', unreachableSince: '2026-10-29T10:00:00.000Z' });
    await h.db.instances.saveReach({ id: 'inst-test', ownerId: TEST_USER.id }, { reachable: false, unreachableSince: '2026-10-29T10:00:00.000Z', toldDown: true });
    expect((await axios.get<{ instance: unknown }>(h.url('/api/identity/instance'))).data.instance).toEqual({ id: 'inst-test', url: 'https://test.example.com', unreachableSince: '2026-10-29T10:00:00.000Z' });
    const go = await axios.get(h.url('/api/identity/go'), signedIn);
    expect([go.status, go.headers.location]).toEqual([302, 'https://test.example.com/api/auth/oidc/start']);
    expect(go.headers['cache-control']).toBe('no-store');
    await h.close();
  });
});

describe('root sending its owner on to a Koala it routes', () => {
  it('waits until root has reached the Koala at its own address, says why while it has not, and sends the owner on once it has', async () => {
    const h = await mountRouter({
      prefix: '/api/identity',
      router: (db) => identityRouter({ servesTenants: false, accounts: { identity: new IdentityService({ role: 'root', signing }, db), signedIn: async () => TEST_USER } }),
    });
    const placed = { id: 'inst-test', ownerId: TEST_USER.id, url: 'https://luno.people.example', createdAt: 'x', updatedAt: 'x', status: 'ready' as const, name: 'luno', meshIp: '100.64.0.7', signIn: { jwk: { kty: 'OKP' as const, crv: 'Ed25519' as const, x: 'x', kid: 'k' }, since: '2026-10-29T00:00:00.000Z' } };
    const shown = async () => (await axios.get<{ instance: { signInWaiting?: string } | null }>(h.url('/api/identity/instance'))).data.instance;
    await h.db.instances.saveInstance({ ...placed, route: {} });
    const notYet = 'root has not reached your Koala at https://luno.people.example yet; it sends you on once your Koala answers there';
    expect(await shown()).toEqual({ id: 'inst-test', url: 'https://luno.people.example', signInWaiting: notYet });
    const held = await axios.get(h.url('/api/identity/go'), quiet);
    expect([held.status, held.data, held.headers.location]).toEqual([409, { error: notYet }, undefined]);

    await h.db.instances.saveInstance({ ...placed, route: { meshIp: '100.64.0.7', why: 'it answered 404' } });
    expect((await shown())?.signInWaiting).toBe(`${notYet} (the last try: it answered 404)`);

    await h.db.instances.saveInstance({ ...placed, route: { meshIp: '100.64.0.7', answeredAt: '2026-12-14T10:00:00.000Z' } });
    expect(await shown()).toEqual({ id: 'inst-test', url: 'https://luno.people.example' });
    const go = await axios.get(h.url('/api/identity/go'), quiet);
    expect([go.status, go.headers.location]).toEqual([302, 'https://luno.people.example/api/auth/oidc/start']);

    await h.db.instances.saveInstance({ ...placed, meshIp: '100.64.0.9', route: { meshIp: '100.64.0.7', answeredAt: '2026-12-14T10:00:00.000Z' } });
    expect((await shown())?.signInWaiting).toBe(notYet);
    await h.close();
  });
});

describe('an instance\'s identity route', () => {
  it('answers where a signed-in person is: here, serving tenants', async () => {
    const h = await mountRouter({ prefix: '/api/identity', router: () => identityRouter({ servesTenants: true }) });
    expect((await axios.get(h.url('/api/identity/instance'))).data).toEqual({ instance: null, servesTenants: true });
  });
});
