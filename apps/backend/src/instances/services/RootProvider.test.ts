import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeJwt, decodeProtectedHeader, SignJWT } from 'jose';
import { APP_SCOPE, appResourceOf, generateRsaSigningJwk, KOALA_CLAIMS, ROOT_WEB_CLIENT, RSA_SIGNING_ALG, SIGNING_ALG } from '../lib/oidc.js';
import { MemoryInstancesStore } from '../testing/memory-store.js';
import { generateIdentityKey, identityKeysFrom } from '../lib/identity-token.js';
import { injectedFetch } from '../../platform/testing/injected-fetch.js';
import { rootWebFor } from '../testing/root-web.js';
import { InstanceReach } from './InstanceReach.js';
import { RootProvider } from './RootProvider.js';
import { unwatchedMachineTokens } from '../testing/registration-code.js';

const nothingHeld = {
  instances: { getInstances: async () => [], getAppClient: async () => undefined, oidcFind: async () => undefined, oidcFindBy: async () => undefined },
  machines: { getLocalAgentDevices: async () => [] },
  accounts: { getUserById: async () => undefined },
} as unknown as ConstructorParameters<typeof RootProvider>[1];

const url = 'https://root.example';
const provider = new RootProvider({ issuer: url, signing: identityKeysFrom(generateIdentityKey()), cookieKey: 'a-provider-that-refuses-clients', proxied: false, reach: new InstanceReach({ open: true }), web: rootWebFor(url), dataKey: 'a'.repeat(64), machineTokens: unwatchedMachineTokens }, nothingHeld);
const answering = provider.provider.callback();
const toRoot = injectedFetch((req, res) => { void answering(req, res); });

afterEach(() => {
  vi.restoreAllMocks();
});

const said = (warn: { mock: { calls: unknown[][] } }): string => warn.mock.calls.map((call) => call.join(' ')).join('\n');

const asToken = (form: Record<string, string>, headers: Record<string, string> = {}) =>
  toRoot(`${url}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(form) });

describe('a client root refuses at its token endpoint', () => {
  it('is logged with its id and the provider\'s reason, never its assertion', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const stranger = identityKeysFrom(generateIdentityKey());
    const assertion = await new SignJWT({}).setProtectedHeader({ alg: SIGNING_ALG, kid: stranger.kid }).setIssuer(ROOT_WEB_CLIENT).setSubject(ROOT_WEB_CLIENT)
      .setAudience(`${url}/elsewhere`).setJti('one').setIssuedAt().setExpirationTime('1m').sign(stranger.privateKey);
    const answer = await asToken({ grant_type: 'client_credentials', client_id: ROOT_WEB_CLIENT, client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion });
    expect(answer.status).toBe(401);
    expect(said(warn)).toContain(`[sign-in] root refused ${ROOT_WEB_CLIENT} at its token endpoint: invalid_client (client authentication failed): audience (aud) must equal the endpoint url, issuer identifier or token endpoint url`);
    expect(said(warn)).not.toContain(assertion);
    expect(said(warn)).not.toContain(assertion.split('.')[2]);
  });

  it('names a client root does not know by the id it gave, never its secret', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const secret = 'a-secret-root-must-never-print';
    const answer = await asToken({ grant_type: 'client_credentials' }, { authorization: `Basic ${Buffer.from(`nobody-known:${secret}`).toString('base64')}` });
    expect(answer.status).toBe(401);
    expect(said(warn)).toContain('[sign-in] root refused nobody-known at its token endpoint: invalid_client (client authentication failed): client not found');
    expect(said(warn)).not.toContain(secret);
  });
});

describe('app OAuth clients and RS256 discovery on root', () => {
  it('publishes both Ed25519 and RS256 keys, exposes userinfo, and issues scoped app-api JWTs with claims only for its own app', async () => {
    const instances = new MemoryInstancesStore();
    const rsaSigning = generateRsaSigningJwk();
    const store = {
      instances,
      machines: { getLocalAgentDevices: async () => [] },
      accounts: { getUserById: async (id: string) => (id === 'owner-1' ? { id: 'owner-1', email: 'owner@example.com', emailVerified: true, twoFactorEnabled: false, createdAt: 'now' } : undefined) },
    } as unknown as ConstructorParameters<typeof RootProvider>[1];
    const rp = new RootProvider({
      issuer: url,
      signing: identityKeysFrom(generateIdentityKey()),
      rsaSigning,
      cookieKey: 'app-client-test-cookie-key',
      proxied: false,
      reach: new InstanceReach({ open: true }),
      web: rootWebFor(url),
      dataKey: 'b'.repeat(64),
      machineTokens: unwatchedMachineTokens,
    }, store);
    const call = injectedFetch((req, res) => { void rp.provider.callback()(req, res); });

    const discovery = await (await call(`${url}/.well-known/openid-configuration`, { headers: { 'x-forwarded-proto': 'https' } })).json() as Record<string, unknown>;
    expect(discovery.userinfo_endpoint).toBe(`${url}/me`);
    expect(discovery.id_token_signing_alg_values_supported).toEqual([SIGNING_ALG, RSA_SIGNING_ALG]);
    const jwks = await (await call(`${url}/jwks`)).json() as { keys: Array<{ kty: string; alg: string }> };
    expect(jwks.keys.map((k) => k.alg)).toEqual([SIGNING_ALG, RSA_SIGNING_ALG]);

    const created = await rp.createAppClient({ instanceId: 'inst-1', ownerId: 'owner-1', deploymentId: 'dep-1', kind: 'app-api', name: 'CLI client' });
    const resource = appResourceOf('inst-1', 'dep-1');
    expect(created.resource).toBe(resource);
    const basic = `Basic ${Buffer.from(`${created.clientId}:${created.clientSecret}`).toString('base64')}`;

    const wrongTarget = await call(`${url}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basic },
      body: new URLSearchParams({ grant_type: 'client_credentials', scope: APP_SCOPE, resource: appResourceOf('inst-1', 'dep-other') }),
    });
    expect(wrongTarget.status).toBe(400);

    const issued = await call(`${url}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basic },
      body: new URLSearchParams({ grant_type: 'client_credentials', scope: APP_SCOPE, resource }),
    });
    expect(issued.status).toBe(200);
    const body = await issued.json() as { access_token: string };
    expect(decodeProtectedHeader(body.access_token).alg).toBe(SIGNING_ALG);
    expect(decodeJwt(body.access_token)).toMatchObject({
      aud: resource,
      scope: APP_SCOPE,
      koala_owner: 'owner-1',
      koala_email: 'owner@example.com',
      koala_deployment: 'dep-1',
      [KOALA_CLAIMS]: [{ role: 'person' }, { role: 'operator' }, { role: 'instance-owner' }],
    });

    expect(await rp.revokeAppClient('inst-1', created.clientId)).toBe(true);
    const afterRevoke = await call(`${url}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basic },
      body: new URLSearchParams({ grant_type: 'client_credentials', scope: APP_SCOPE, resource }),
    });
    expect(afterRevoke.status).toBe(401);
  });
});
