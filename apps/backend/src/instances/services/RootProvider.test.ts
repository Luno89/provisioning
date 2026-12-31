import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeJwt, decodeProtectedHeader, SignJWT } from 'jose';
import { APP_SCOPE, appResourceOf, CLI_CLIENT, KOALA_CLAIMS, ROOT_WEB_CLIENT, RSA_SIGNING_ALG, SIGNING_ALG } from '../lib/oidc.js';
import { MemoryInstancesStore } from '../testing/memory-store.js';
import { appSigningKeysFrom, generateAppSigningKey, generateIdentityKey, identityKeysFrom } from '../lib/identity-token.js';
import { injectedFetch } from '../../platform/testing/injected-fetch.js';
import { rootWebFor } from '../testing/root-web.js';
import { InstanceReach } from './InstanceReach.js';
import { RootProvider } from './RootProvider.js';
import { unwatchedMachineTokens, unwatchedSignIns } from '../testing/registration-code.js';

const nothingHeld = {
  instances: { getInstances: async () => [], getAppClient: async () => undefined, oidcFind: async () => undefined, oidcFindBy: async () => undefined },
  machines: { getLocalAgentDevices: async () => [] },
  accounts: { getUserById: async () => undefined, shares: async () => [] },
} as unknown as ConstructorParameters<typeof RootProvider>[1];

const url = 'https://root.example';
const provider = new RootProvider({ issuer: url, signing: identityKeysFrom(generateIdentityKey()), cookieKey: 'a-provider-that-refuses-clients', proxied: false, reach: new InstanceReach({ open: true }), web: rootWebFor(url), dataKey: 'a'.repeat(64), machineTokens: unwatchedMachineTokens, signIns: unwatchedSignIns }, nothingHeld);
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

describe('the apps of a Koala its owner can share', () => {
  it('are the ones root signs people in to, each with the roles its people can be given and no app of another Koala', async () => {
    const instances = new MemoryInstancesStore();
    const rp = new RootProvider({ issuer: url, signing: identityKeysFrom(generateIdentityKey()), cookieKey: 'apps-a-koala-shares', proxied: false, reach: new InstanceReach({ open: true }), web: rootWebFor(url), dataKey: 'c'.repeat(64), machineTokens: unwatchedMachineTokens, signIns: unwatchedSignIns }, { ...nothingHeld, instances });
    const signsInTo = (instanceId: string, deploymentId: string, appType: string) =>
      rp.createAppClient({ instanceId, ownerId: 'owner-1', deploymentId, kind: 'app-sso', name: `${deploymentId} sign-in`, appType, redirectUris: [`https://${deploymentId}.example/callback`] });
    await signsInTo('inst-1', 'books', 'audiobookshelf');
    await signsInTo('inst-1', 'shop', 'odoo');
    await signsInTo('inst-2', 'films', 'audiobookshelf');
    await rp.createAppClient({ instanceId: 'inst-1', ownerId: 'owner-1', deploymentId: 'books', kind: 'app-api', name: 'a script' });
    const apps = (await rp.appsOn('inst-1')).sort((a, b) => a.app.localeCompare(b.app));
    expect(apps).toMatchObject([
      { app: 'books', name: 'books sign-in', normal: 'user', admin: 'admin', choices: ['guest', 'user', 'admin'], address: 'https://books.example' },
      { app: 'shop', name: 'shop sign-in', normal: 'user', admin: 'admin', choices: ['user', 'admin'], address: 'https://shop.example' },
    ]);
    expect(apps).toHaveLength(2);
  });
});

describe('a person\'s open pages while the CLI\'s sign-ins end', () => {
  const rootWithTheCli = async () => {
    const instances = new MemoryInstancesStore();
    const told: string[] = [];
    const rp = new RootProvider({ issuer: url, signing: identityKeysFrom(generateIdentityKey()), cookieKey: 'the-cli-signs-in-here', proxied: false, reach: new InstanceReach({ open: true }), web: rootWebFor(url), dataKey: 'd'.repeat(64), machineTokens: unwatchedMachineTokens, signIns: { ...unwatchedSignIns, changed: (personId) => { told.push(personId); } } }, { ...nothingHeld, instances });
    const signedIn = (accountId: string, clientId: string): Promise<string> => new rp.provider.Grant({ accountId, clientId }).save();
    return { rp, told, signedIn };
  };

  it('are told when one is ended from the Security list, and not when there was none to end', async () => {
    const { rp, told, signedIn } = await rootWithTheCli();
    const [anns, bos, web] = [await signedIn('ann', CLI_CLIENT), await signedIn('bo', CLI_CLIENT), await signedIn('ann', ROOT_WEB_CLIENT)];
    expect(await rp.cliSignInsOf('ann')).toEqual(new Set([anns]));
    for (const notHers of [bos, web, 'nothing']) await rp.endCliSignIn('ann', notHers);
    expect(told).toEqual([]);
    expect([await rp.provider.Grant.find(bos), await rp.provider.Grant.find(web)]).not.toContain(undefined);
    await rp.endCliSignIn('ann', anns);
    expect(told).toEqual(['ann']);
    expect(await rp.cliSignInsOf('ann')).toEqual(new Set());
  });

  it('are told when koala logout ends it, once it has', async () => {
    const { rp, told, signedIn } = await rootWithTheCli();
    const grantId = await signedIn('ann', CLI_CLIENT);
    const client = (await rp.provider.Client.find(CLI_CLIENT))!;
    const token = await new rp.provider.RefreshToken({ accountId: 'ann', client, grantId, gty: 'authorization_code', scope: 'openid offline_access' } as never).save();
    const served = rp.provider.callback();
    const answer = await injectedFetch((req, res) => { void served(req, res); })(`${url}/token/revocation`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: CLI_CLIENT, token }) });
    expect(answer.status).toBe(200);
    expect(told).toEqual(['ann']);
    expect(await rp.cliSignInsOf('ann')).toEqual(new Set());
  });

  it('are told when the person signs out everywhere', async () => {
    const { rp, told, signedIn } = await rootWithTheCli();
    await signedIn('ann', CLI_CLIENT);
    await rp.revoke({ personId: 'ann', because: 'signed-out-everywhere', at: '2026-12-30T10:00:00.000Z' });
    expect(told).toEqual(['ann']);
    expect(await rp.cliSignInsOf('ann')).toEqual(new Set());
  });
});

describe('app OAuth clients and RS256 discovery on root', () => {
  it('publishes both Ed25519 and RS256 keys, exposes userinfo, and issues scoped app-api JWTs with claims only for its own app', async () => {
    const instances = new MemoryInstancesStore();
    const appSigning = appSigningKeysFrom(generateAppSigningKey());
    const appSigningPrevious = appSigningKeysFrom(generateAppSigningKey());
    const store = {
      instances,
      machines: { getLocalAgentDevices: async () => [] },
      accounts: { getUserById: async (id: string) => (id === 'owner-1' ? { id: 'owner-1', email: 'owner@example.com', emailVerified: true, twoFactorEnabled: false, createdAt: 'now' } : undefined), shares: async () => [] },
    } as unknown as ConstructorParameters<typeof RootProvider>[1];
    const rp = new RootProvider({
      issuer: url,
      signing: identityKeysFrom(generateIdentityKey()),
      appSigning,
      appSigningPrevious: [appSigningPrevious],
      cookieKey: 'app-client-test-cookie-key',
      proxied: false,
      reach: new InstanceReach({ open: true }),
      web: rootWebFor(url),
      dataKey: 'b'.repeat(64),
      machineTokens: unwatchedMachineTokens,
      signIns: unwatchedSignIns,
    }, store);
    const call = injectedFetch((req, res) => { void rp.provider.callback()(req, res); });

    const discovery = await (await call(`${url}/.well-known/openid-configuration`, { headers: { 'x-forwarded-proto': 'https' } })).json() as Record<string, unknown>;
    expect(discovery.userinfo_endpoint).toBe(`${url}/me`);
    expect(discovery.id_token_signing_alg_values_supported).toEqual([SIGNING_ALG, RSA_SIGNING_ALG]);
    const jwks = await (await call(`${url}/jwks`)).json() as { keys: Array<{ kty: string; alg: string; kid: string }> };
    expect(jwks.keys.map((k) => k.alg)).toEqual([SIGNING_ALG, RSA_SIGNING_ALG, RSA_SIGNING_ALG]);
    expect(jwks.keys.map((k) => k.kid)).toContain(appSigning.kid);
    expect(jwks.keys.map((k) => k.kid)).toContain(appSigningPrevious.kid);

    const created = await rp.createAppClient({ instanceId: 'inst-1', ownerId: 'owner-1', deploymentId: 'dep-1', kind: 'app-api', name: 'CLI client' });
    const resource = appResourceOf('inst-1', 'dep-1');
    expect(created.resource).toBe(resource);
    const basic = `Basic ${Buffer.from(`${created.clientId}:${created.clientSecret}`).toString('base64')}`;

    const tokenFor = (target: string) => call(`${url}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basic },
      body: new URLSearchParams({ grant_type: 'client_credentials', scope: APP_SCOPE, resource: target }),
    });

    const wrongTarget = await tokenFor(appResourceOf('inst-1', 'dep-other'));
    expect(wrongTarget.status).toBe(400);

    const issued = await tokenFor(resource);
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
    const afterRevoke = await tokenFor(resource);
    expect(afterRevoke.status).toBe(401);

    const apiForRevoke = await rp.createAppClient({ instanceId: 'inst-1', ownerId: 'owner-1', deploymentId: 'dep-1', kind: 'app-api', name: 'Revoked on sign-out' });
    const apiBasic = `Basic ${Buffer.from(`${apiForRevoke.clientId}:${apiForRevoke.clientSecret}`).toString('base64')}`;
    const apiToken = () => call(`${url}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: apiBasic },
      body: new URLSearchParams({ grant_type: 'client_credentials', scope: APP_SCOPE, resource }),
    });
    expect((await apiToken()).status).toBe(200);
    await rp.revoke({ personId: 'owner-1', at: new Date().toISOString(), because: 'signed-out-everywhere' });
    expect((await apiToken()).status).toBe(401);

    const sso = await rp.createAppClient({
      instanceId: 'inst-1',
      ownerId: 'owner-1',
      deploymentId: 'dep-odoo',
      kind: 'app-sso',
      name: 'Odoo SSO',
      appType: 'odoo',
      redirectUris: ['https://shop.bo.nowrinkles.app/auth_oauth/signin'],
      authMethod: 'client_secret_basic',
    });
    const noPkceAuth = await call(`${url}/auth?${new URLSearchParams({
      client_id: sso.clientId,
      redirect_uri: 'https://shop.bo.nowrinkles.app/auth_oauth/signin',
      response_type: 'code',
      scope: 'openid profile email',
    }).toString()}`, { redirect: 'manual' });
    expect(noPkceAuth.status).toBe(303);
    expect(noPkceAuth.headers.get('location')).toContain('error=invalid_request');
    expect(noPkceAuth.headers.get('location')).toContain('PKCE');

    await expect(rp.resourceServerInfo(appResourceOf('inst-1', 'dep-odoo'), { clientId: sso.clientId, koala_kind: 'app-sso', koala_owner: 'owner-1', koala_instance: 'inst-1', koala_deployment: 'dep-odoo' })).rejects.toMatchObject({ message: 'invalid_target', error_description: 'an app sign-in client takes no resource tokens' });

    await instances.deleteInstance('inst-1');
    expect(await instances.getAppClients('inst-1')).toEqual([]);
  });
});
