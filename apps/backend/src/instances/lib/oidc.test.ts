import { describe, expect, it } from 'vitest';
import { originalPositionFor, TraceMap, type SourceMapInput } from '@jridgewell/trace-mapping';
import { generateIdentityKey, identityKeysFrom } from './identity-token.js';
import {
  admittedTo, cliMetadata, cliRefusal, NO_KOALA_FOR_THE_CLI, asIssuerRequest, BACKCHANNEL_PATH, CALLBACK_PATH, claimsFor, clientAt, claimsShaped, clientMetadata, confirmationProblem, instanceClient,
  appsOnKoala, holdsOnlyApps, withOwnAppShares, logoutClaims, LOGOUT_EVENT, logoutPage, LOGOUT_SCRIPT_PATH, projectAppShares, publicJwkOf, publicJwkShaped, refusedClientOf, resumeAt, ROOT_WEB_CLIENT, rootWebMetadata, safeNextPath, servedScript, signInRefusal, signInWaitingFor, tokenRefusalLine,
  webSessionVouches,
} from './oidc.js';

const keys = identityKeysFrom(generateIdentityKey());
const jwk = publicJwkOf(keys);

describe('who root signs in where', () => {
  it('signs only its owner in to an instance', () => {
    expect(signInRefusal({ kind: 'instance', owner: 'u1' }, 'u1')).toBeUndefined();
    expect(signInRefusal({ kind: 'instance', owner: 'u1' }, 'u2')).toBe('this instance belongs to someone else');
  });

  it('signs in to an instance someone on a project of it, and refuses anyone on none', () => {
    expect(signInRefusal({ kind: 'instance', owner: 'u1' }, 'u2', { projects: [{ project: 'p1' }], apps: [] })).toBeUndefined();
    expect(signInRefusal({ kind: 'instance', owner: 'u1' }, 'u2', { projects: [], apps: [] })).toBe('this instance belongs to someone else');
  });

  it('signs in to an app its owner and whoever it is shared with, and refuses someone without a share on it', () => {
    const shop = { kind: 'app-sso', owner: 'u1', deploymentId: 'dep-shop' } as const;
    expect(signInRefusal(shop, 'u1')).toBeUndefined();
    expect(signInRefusal(shop, 'u2', { projects: [], apps: [{ app: 'dep-shop', as: 'admin' }] })).toBeUndefined();
    expect(signInRefusal(shop, 'u2', { projects: [{ project: 'p1' }], apps: [{ app: 'dep-blog', as: 'admin' }] })).toBe('this app is not shared with you');
    expect(signInRefusal(shop, 'u2')).toBe('this app is not shared with you');
  });

  it('issues someone an app claim for each app shared with them, at the Koala and at the app, naming the role they hold there', () => {
    const shares = { projects: [{ project: 'p1' }], apps: [{ app: 'dep-shop', as: 'admin' }] };
    expect(claimsFor({ id: 'u2' }, { kind: 'instance', owner: 'u1' }, shares)).toEqual([
      { role: 'person' }, { role: 'collaborator', project: 'p1' }, { role: 'app', app: 'dep-shop', as: 'admin' },
    ]);
    expect(claimsFor({ id: 'u2' }, { kind: 'app-sso', owner: 'u1' }, shares)).toEqual([{ role: 'person' }, { role: 'app', app: 'dep-shop', as: 'admin' }]);
    expect(claimsFor({ id: 'u1' }, { kind: 'app-sso', owner: 'u1' }, { projects: [], apps: [{ app: 'dep-shop', as: 'admin' }] })).toEqual([
      { role: 'person' }, { role: 'operator' }, { role: 'instance-owner' }, { role: 'app', app: 'dep-shop', as: 'admin' },
    ]);
  });

  it('shares each app on a project someone is on with them as the app\'s admin, and nothing of an app on another project, on none, or an API client', () => {
    const sso = (deploymentId: string, projectId?: string) => ({ deploymentId, kind: 'app-sso' as const, appType: 'odoo', ...(projectId ? { projectId } : {}) });
    const clients = [sso('dep-shop', 'p1'), sso('dep-blog', 'p2'), sso('dep-own'), { deploymentId: 'dep-api', kind: 'app-api' as const, projectId: 'p1' }];
    const adminOf = (appType: string | undefined) => (appType === 'odoo' ? 'admin' : undefined);
    expect(projectAppShares(clients, ['p1'], adminOf)).toEqual([{ app: 'dep-shop', as: 'admin' }]);
    expect(projectAppShares(clients, ['p1', 'p2'], adminOf)).toEqual([{ app: 'dep-shop', as: 'admin' }, { app: 'dep-blog', as: 'admin' }]);
    expect(projectAppShares(clients, [], adminOf)).toEqual([]);
    expect(projectAppShares([{ deploymentId: 'dep-x', kind: 'app-sso', appType: 'vllm', projectId: 'p1' }], ['p1'], adminOf)).toEqual([]);
  });

  it('names each app of a Koala root signs people in to with its name, its project if it has one, the roles it gives, and the address it answers on', () => {
    const sso = (deploymentId: string, projectId: string | undefined, redirectUris?: string[]) => ({ deploymentId, kind: 'app-sso' as const, name: `${deploymentId} app`, appType: 'odoo', ...(projectId ? { projectId } : {}), ...(redirectUris ? { redirectUris } : {}) });
    const clients = [
      sso('dep-shop', 'p1', ['https://shop.ann.example/auth_oauth/signin', 'https://shop.other.example/auth_oauth/signin']),
      sso('dep-blog', 'p2'),
      sso('dep-own', undefined, ['https://own.ann.example/cb']),
      { deploymentId: 'dep-api', kind: 'app-api' as const, name: 'api', projectId: 'p1' },
      { ...sso('dep-model', 'p1', ['https://model.ann.example/cb']), appType: 'vllm' },
    ];
    const odoo = { normal: 'user', admin: 'admin', choices: ['user', 'admin'] };
    const rolesOf = (appType: string | undefined) => (appType === 'odoo' ? odoo : undefined);
    expect(appsOnKoala(clients, rolesOf)).toEqual([
      { app: 'dep-shop', name: 'dep-shop app', projectId: 'p1', ...odoo, address: 'https://shop.ann.example' },
      { app: 'dep-blog', name: 'dep-blog app', projectId: 'p2', ...odoo },
      { app: 'dep-own', name: 'dep-own app', ...odoo, address: 'https://own.ann.example' },
    ]);
  });

  it('gives someone the role the owner shared an app with them in, in place of the admin role a project of theirs gives on it', () => {
    const fromProjects = [{ app: 'dep-shop', as: 'admin' }, { app: 'dep-blog', as: 'admin' }];
    expect(withOwnAppShares(fromProjects, [{ app: 'dep-shop', as: 'user' }, { app: 'dep-own', as: 'user' }])).toEqual([
      { app: 'dep-shop', as: 'user' }, { app: 'dep-own', as: 'user' }, { app: 'dep-blog', as: 'admin' },
    ]);
    expect(withOwnAppShares(fromProjects, [])).toEqual(fromProjects);
  });

  it('sends someone who holds only apps here on to root\'s launcher, and no one who holds a project or owns the Koala', () => {
    expect(holdsOnlyApps('u1', 'u2', [{ role: 'person' }, { role: 'app', app: 'dep-shop', as: 'user' }])).toBe(true);
    expect(holdsOnlyApps('u1', 'u2', [{ role: 'person' }, { role: 'collaborator', project: 'p1' }, { role: 'app', app: 'dep-shop', as: 'admin' }])).toBe(false);
    expect(holdsOnlyApps('u1', 'u1', [{ role: 'person' }, { role: 'instance-owner' }, { role: 'app', app: 'dep-shop', as: 'admin' }])).toBe(false);
    expect(holdsOnlyApps('u1', 'u2', [{ role: 'person' }])).toBe(false);
  });

  it('gives the CLI a Koala only to its owner and its collaborators: a stranger hears it is not theirs, and someone who holds only apps is sent to their browser', () => {
    expect(cliRefusal('u1', 'u1', [{ role: 'person' }, { role: 'instance-owner' }])).toBeUndefined();
    expect(cliRefusal('u1', 'u2', [{ role: 'person' }, { role: 'collaborator', project: 'p1' }, { role: 'app', app: 'dep-shop', as: 'admin' }])).toBeUndefined();
    expect(cliRefusal('u1', 'u2', [{ role: 'person' }, { role: 'app', app: 'dep-shop', as: 'user' }])).toBe('only apps on that Koala are shared with you, and you use those in your browser: open them from root');
    expect(cliRefusal('u1', 'u2', [{ role: 'person' }])).toBe(NO_KOALA_FOR_THE_CLI);
  });

  it('registers the CLI as a client with no secret, for the person\'s own computer, that signs in through the browser or with a code', () => {
    expect(cliMetadata()).toEqual({
      client_id: 'koala-cli', client_name: 'The Koala CLI', application_type: 'native', koala_kind: 'cli',
      redirect_uris: ['http://127.0.0.1/signed-in'], response_types: ['code'], scope: 'openid email offline_access koala',
      grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:device_code', 'urn:ietf:params:oauth:grant-type:token-exchange'],
      token_endpoint_auth_method: 'none', id_token_signed_response_alg: 'Ed25519',
    });
  });

  it('lets an instance admit someone root names an app holder there', () => {
    expect(admittedTo('u1', 'u2', [{ role: 'person' }, { role: 'app', app: 'dep-shop', as: 'user' }])).toBeUndefined();
  });

  it('issues a collaborator a claim per project of the instance they are on, with the role they hold there and their own additions and removals, and nothing of its owner\'s', () => {
    expect(claimsFor({ id: 'u2' }, { kind: 'instance', owner: 'u1' }, { projects: [{ project: 'p1' }, { project: 'p2', as: 'builder', plus: ['see-env'], minus: ['work'] }], apps: [] })).toEqual([
      { role: 'person' }, { role: 'collaborator', project: 'p1' }, { role: 'collaborator', project: 'p2', as: 'builder', plus: ['see-env'], minus: ['work'] },
    ]);
    expect(claimsFor({ id: 'u2' }, { kind: 'root-web' }, { projects: [{ project: 'p1' }], apps: [{ app: 'dep-shop', as: 'admin' }] })).toEqual([{ role: 'person' }]);
  });

  it('lets an instance admit its owner and whoever root names a collaborator there, and no one else', () => {
    expect(admittedTo('u1', 'u1', [{ role: 'person' }, { role: 'instance-owner' }])).toBeUndefined();
    expect(admittedTo('u1', 'u2', [{ role: 'person' }, { role: 'collaborator', project: 'p1' }])).toBeUndefined();
    expect(admittedTo('u1', 'u2', [{ role: 'person' }])).toBe('this instance belongs to someone else');
  });

  it('issues an instance\'s owner the operator and owner claims there, and anyone else only a person\'s', () => {
    expect(claimsFor({ id: 'u1' }, { kind: 'instance', owner: 'u1' })).toEqual([{ role: 'person' }, { role: 'operator' }, { role: 'instance-owner' }]);
    expect(claimsFor({ id: 'u2', roles: ['operator'] }, { kind: 'instance', owner: 'u1' })).toEqual([{ role: 'person' }]);
  });

  it('signs anyone in to root\'s own web app, with the claims root gives them', () => {
    expect(signInRefusal({ kind: 'root-web' }, 'u2')).toBeUndefined();
    expect(claimsFor({ id: 'u1', roles: ['operator'] }, { kind: 'root-web' })).toEqual([{ role: 'person' }, { role: 'operator' }]);
    expect(claimsFor({ id: 'u2' }, { kind: 'root-web' })).toEqual([{ role: 'person' }]);
  });

  it('describes root\'s own web app as a client signing in back at root, by the key root made as it started, with no back-channel', () => {
    const metadata = rootWebMetadata('https://koala.example.com/', jwk);
    expect(metadata).toMatchObject({
      client_id: ROOT_WEB_CLIENT,
      redirect_uris: [`https://koala.example.com${CALLBACK_PATH}`],
      post_logout_redirect_uris: ['https://koala.example.com/'],
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'private_key_jwt',
      koala_kind: 'root-web',
      jwks: { keys: [{ ...jwk, alg: 'Ed25519', use: 'sig' }] },
    });
    expect(metadata).not.toHaveProperty('backchannel_logout_uri');
  });

  it('reads back only claims it could have issued', () => {
    expect(claimsShaped([{ role: 'person' }, { role: 'collaborator', project: 'p1' }])).toBe(true);
    expect(claimsShaped([{ role: 'collaborator' }])).toBe(false);
    expect(claimsShaped([{ role: 'collaborator', project: 'p1', as: 'builder', plus: ['build'], minus: ['work'] }])).toBe(true);
    expect(claimsShaped([{ role: 'collaborator', project: 'p1', as: 7 }])).toBe(false);
    expect(claimsShaped([{ role: 'collaborator', project: 'p1', plus: ['rule-everything'] }])).toBe(false);
    expect(claimsShaped([{ role: 'collaborator', project: 'p1', minus: 'work' }])).toBe(false);
    expect(claimsShaped([{ role: 'person' }, { role: 'shared', project: 'p1', as: 'client' }])).toBe(false);
    expect(claimsShaped([{ role: 'root' }])).toBe(false);
    expect(claimsShaped([{ role: 'person' }, { role: 'space-of', person: 'owner' }])).toBe(true);
    expect(claimsShaped([{ role: 'space-of' }])).toBe(false);
    expect(claimsShaped([{ role: 'person' }, { role: 'app', app: 'dep-shop', as: 'admin' }])).toBe(true);
    expect(claimsShaped([{ role: 'app', app: 'dep-shop' }])).toBe(false);
    expect(claimsShaped([{ role: 'app', as: 'admin' }])).toBe(false);
    expect(claimsShaped('person')).toBe(false);
  });
});

describe('an instance as root\'s client', () => {
  it('describes a client by the key it named, signing in back at its own address and hearing logouts there', () => {
    const metadata = clientMetadata({ clientId: 'inst-u1', kind: 'instance', url: 'https://u1.example.com/', key: jwk, owner: 'u1' });
    expect(metadata).toMatchObject({
      client_id: 'inst-u1',
      redirect_uris: [`https://u1.example.com${CALLBACK_PATH}`],
      backchannel_logout_uri: `https://u1.example.com${BACKCHANNEL_PATH}`,
      token_endpoint_auth_method: 'private_key_jwt',
      koala_kind: 'instance',
      koala_owner: 'u1',
    });
    expect((metadata.jwks as { keys: { kid: string }[] }).keys[0]!.kid).toBe(keys.kid);
  });

  it('knows an instance as a client only once it has named its key', () => {
    const record = { id: 'inst-u1', ownerId: 'u1', url: 'https://u1.example.com' };
    expect(instanceClient(record)).toBeUndefined();
    expect(instanceClient({ ...record, signIn: { jwk, since: 'x' } })).toMatchObject({ clientId: 'inst-u1', owner: 'u1' });
  });

  it('says an instance has not registered at root until it has, and then that root waits to hear its address', () => {
    expect(signInWaitingFor({ url: '' })).toBe('your Koala has not registered at root yet; it does so as it starts, with the code root gave it when it was put on your machine');
    expect(signInWaitingFor({ url: '', signIn: { jwk, since: 'x' } })).toBe('your Koala has registered at root; root lets it in once your machine has told root the address Koala answers at, as putting Koala on it finishes');
    expect(signInWaitingFor({ url: 'https://u1.example.com', signIn: { jwk, since: 'x' } })).toBeUndefined();
  });

  it('holds a Koala root routes until root has reached it at its address from the machine it is on now, and one it does not route not at all', () => {
    const heard = { url: 'https://luno.people.example', signIn: { jwk, since: 'x' }, meshIp: '100.64.0.7' };
    const notYet = 'root has not reached your Koala at https://luno.people.example yet; it sends you on once your Koala answers there';
    expect(signInWaitingFor({ ...heard, route: {} })).toBe(notYet);
    expect(signInWaitingFor({ ...heard, route: { meshIp: '100.64.0.7', why: 'it answered 404' } })).toBe(`${notYet} (the last try: it answered 404)`);
    expect(signInWaitingFor({ ...heard, route: { meshIp: '100.64.0.7', answeredAt: 'x' } })).toBeUndefined();
    expect(signInWaitingFor({ ...heard, meshIp: '100.64.0.9', route: { meshIp: '100.64.0.7', answeredAt: 'x' } })).toBe(notYet);
    expect(signInWaitingFor(heard)).toBeUndefined();
  });

  it('says why root sends no one to a Koala whose machine\'s address root no longer trusts, before anything else', () => {
    const meshRefusal = { reason: 'Koala\'s private network no longer gives 100.64.0.9 to one of your machines', at: 'x' };
    expect(signInWaitingFor({ url: 'https://u1.example.com', signIn: { jwk, since: 'x' }, machine: 'desk', meshRefusal })).toBe('your Koala\'s machine desk is not on your private network: Koala\'s private network no longer gives 100.64.0.9 to one of your machines');
    expect(signInWaitingFor({ url: '', machine: 'desk', meshRefusal })).toBe('your Koala\'s machine desk is not on your private network: Koala\'s private network no longer gives 100.64.0.9 to one of your machines');
  });

  it('holds a registered instance\'s token requests while its install has yet to tell root its address, and only then', () => {
    const record = { id: 'inst-u1', ownerId: 'u1', url: '', signIn: { jwk, since: 'x' } };
    const installing = { id: 'install-1', machineId: 'desk', at: 'x', state: 'installing' as const };
    expect(clientAt(undefined)).toBeUndefined();
    expect(clientAt({ ...record, signIn: undefined, install: installing })).toBeUndefined();
    expect(clientAt({ ...record, install: installing })).toEqual({ waiting: signInWaitingFor(record) });
    expect(clientAt({ ...record, install: { ...installing, state: 'asked' } })).toEqual({ waiting: signInWaitingFor(record) });
    expect(clientAt({ ...record, install: { ...installing, state: 'failed' } })).toBeUndefined();
    expect(clientAt(record)).toBeUndefined();
    expect(clientAt({ ...record, url: 'https://u1.example.com', install: installing })).toEqual({ client: instanceClient({ ...record, url: 'https://u1.example.com' }) });
  });

  it('takes a key only when its kid is its own thumbprint', () => {
    expect(publicJwkShaped(jwk)).toBe(true);
    expect(publicJwkShaped({ ...jwk, kid: 'chosen' })).toBe(false);
    expect(publicJwkShaped({ ...jwk, kty: 'RSA' })).toBe(false);
  });

  it('carries a revocation in a back-channel logout token for one client', () => {
    expect(logoutClaims('https://app.example.com/oidc', 'inst-u1', { subject: 'u1', at: '2026-10-29T00:00:00.000Z', why: 'signed-out-everywhere' }, 1_800_000_000)).toMatchObject({
      iss: 'https://app.example.com/oidc', aud: 'inst-u1', sub: 'u1', iat: 1_800_000_000, exp: 1_800_000_120, events: { [LOGOUT_EVENT]: {} },
      koala_revoked_at: '2026-10-29T00:00:00.000Z', koala_why: 'signed-out-everywhere',
    });
    expect(logoutClaims('https://app.example.com/oidc', 'inst-u1', { subject: 'u2', at: '2026-10-29T00:00:00.000Z', why: 'removed-from-project', projectId: 'p1' }, 1_800_000_000)).toMatchObject({
      sub: 'u2', koala_why: 'removed-from-project', koala_project: 'p1',
    });
    expect(logoutClaims('https://app.example.com/oidc', 'inst-u1', { subject: 'u1', at: '2026-10-29T00:00:00.000Z', why: 'signed-out-everywhere' }, 1_800_000_000)).not.toHaveProperty('koala_project');
    expect(logoutClaims('https://app.example.com/oidc', 'inst-u1', { subject: 'u2', at: '2026-10-29T00:00:00.000Z', why: 'removed-from-project', projectId: 'p1', left: true }, 1_800_000_000)).toMatchObject({ koala_project: 'p1', koala_left: true });
    expect(logoutClaims('https://app.example.com/oidc', 'inst-u1', { subject: 'u2', at: '2026-10-29T00:00:00.000Z', why: 'removed-from-project', projectId: 'p1' }, 1_800_000_000)).not.toHaveProperty('koala_left');
    expect(logoutClaims('https://app.example.com/oidc', 'inst-u1', { subject: 'u2', at: '2026-10-29T00:00:00.000Z', why: 'removed-from-app', appId: 'dep-shop', left: true }, 1_800_000_000)).toMatchObject({ koala_why: 'removed-from-app', koala_app: 'dep-shop', koala_left: true });
    expect(logoutClaims('https://app.example.com/oidc', 'inst-u1', { subject: 'u2', at: '2026-10-29T00:00:00.000Z', why: 'removed-from-app', appId: 'dep-shop' }, 1_800_000_000)).not.toHaveProperty('koala_project');
  });

  it('names the one sign-in that ended, and claims nothing else of the person was revoked', () => {
    const claims = logoutClaims('https://app.example.com/oidc', 'inst-u1', { subject: 'u1', signIn: 'grant-1' }, 1_800_000_000);
    expect(claims).toMatchObject({ aud: 'inst-u1', sub: 'u1', sid: 'grant-1', events: { [LOGOUT_EVENT]: {} } });
    for (const revocation of ['koala_revoked_at', 'koala_why']) expect(claims).not.toHaveProperty(revocation);
  });

  it('sends someone on only to a path of its own', () => {
    expect(safeNextPath('/projects/abc')).toBe('/projects/abc');
    expect(safeNextPath('//evil.example.com')).toBeUndefined();
    expect(safeNextPath('https://evil.example.com')).toBeUndefined();
    expect(safeNextPath('/a\nSet-Cookie: x')).toBeUndefined();
  });
});

describe('the provider answers as root\'s public address, whatever host a request named', () => {
  it('puts the issuer\'s own host and scheme on every request, over anything the client sent', () => {
    expect(asIssuerRequest('https://app.example.com/oidc', { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'http' }, true, '10.0.0.1'))
      .toEqual({ 'x-forwarded-host': 'app.example.com', 'x-forwarded-proto': 'https' });
    expect(asIssuerRequest('http://localhost:3231/oidc', {}, false, '127.0.0.1')).toEqual({ 'x-forwarded-host': 'localhost:3231', 'x-forwarded-proto': 'http', 'x-forwarded-for': '127.0.0.1' });
  });

  it('keeps the address the proxy in front reported, and trusts no client-sent one when nothing is in front', () => {
    expect(asIssuerRequest('https://app.example.com/oidc', { 'x-forwarded-for': '203.0.113.9' }, true, '127.0.0.1')['x-forwarded-for']).toBe('203.0.113.9');
    expect(asIssuerRequest('http://localhost:3231/oidc', { 'x-forwarded-for': '203.0.113.9' }, false, '10.0.2.15')['x-forwarded-for']).toBe('10.0.2.15');
  });
});

describe('which client root names when it refuses one at its token endpoint', () => {
  const unsigned = (claims: Record<string, unknown>): string =>
    `${Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.`;

  it('takes the client it found, else the id it was given, else the one its basic sign-in or its assertion names', () => {
    expect(refusedClientOf({ clientId: 'found', params: { client_id: 'given' } })).toBe('found');
    expect(refusedClientOf({ params: { client_id: 'given' }, authorization: `Basic ${Buffer.from('basic:secret').toString('base64')}` })).toBe('given');
    expect(refusedClientOf({ params: {}, authorization: `Basic ${Buffer.from('basic:secret').toString('base64')}` })).toBe('basic');
    expect(refusedClientOf({ params: { client_assertion: unsigned({ sub: 'asserted' }) } })).toBe('asserted');
    expect(refusedClientOf({ params: { client_assertion: 'not a token' } })).toBeUndefined();
  });

  it('says the provider\'s error, its description and its detail, and leaves out what it was not told', () => {
    expect(tokenRefusalLine('i-1', { error: 'invalid_grant', error_description: 'grant request is invalid' })).toBe('[sign-in] root refused i-1 at its token endpoint: invalid_grant (grant request is invalid)');
    expect(tokenRefusalLine(undefined, { error: 'invalid_request', error_detail: 'no client authentication mechanism provided' })).toBe('[sign-in] root refused a client that named no id at its token endpoint: invalid_request: no client authentication mechanism provided');
  });
});

describe('root\'s page for a browser logging out', () => {
  const form = '<form method="post" action="/oidc/session/end/confirm" id="op.logoutForm"><input type="hidden" name="xsrf" value="x"/></form>';

  it('ends root\'s sign-in in this browser at once, whichever Koala the person logged out of, and asks nothing', () => {
    const page = logoutPage(form);
    expect(page).toContain('<input type="hidden" name="logout" value="yes"/></form>');
    expect(page).toContain(`<script src="${LOGOUT_SCRIPT_PATH}"></script>`);
    expect(page.indexOf('</form>')).toBeLessThan(page.indexOf('<script'));
    expect(page).not.toMatch(/ on[a-z]+=/);
    expect(page).not.toContain('<button');
  });

  it('submits through a script root serves itself, since root\'s policy runs no inline script', () => {
    expect(LOGOUT_SCRIPT_PATH).toBe('/oidc/logout.js');
  });
});

describe('a script root serves from a file of its own', () => {
  const PATH = 'apps/backend/assets/shown.js';
  const FILE = 'koala-checkout:///apps/backend/assets/shown.js';
  const SCRIPT = "const shown = () => 1;\n  shown();\n";

  const mapOf = (served: string): TraceMap => {
    const url = /\n\/\/# sourceMappingURL=data:application\/json;base64,(\S+)\n$/.exec(served)?.[1];
    if (url === undefined) throw new Error(`no inline map ends ${served}`);
    return new TraceMap(JSON.parse(Buffer.from(url, 'base64').toString('utf8')) as SourceMapInput);
  };

  it('is sent as the file is, with a map that names the file by its path in the repository alone, never where the server runs', () => {
    const served = servedScript(SCRIPT, PATH);
    expect(served.startsWith(SCRIPT)).toBe(true);
    expect(mapOf(served).sources).toEqual([FILE]);
  });

  it('maps every place in what the browser runs to the same line and column of the file', () => {
    const map = mapOf(servedScript(SCRIPT, PATH));
    for (const [line, column] of [[1, 0], [1, 14], [1, 21], [2, 2], [2, 8]] as const) {
      expect(originalPositionFor(map, { line, column })).toEqual({ source: FILE, line, column, name: null });
    }
  });
});

describe('a sign-in again that confirms a risky action', () => {
  const started = Date.parse('2026-12-12T10:00:00.400Z');
  const at = (iso: string) => Date.parse(iso) / 1000;

  it('counts only a sign-in root made after the confirmation started, for the person signed in here', () => {
    expect(confirmationProblem(started, at('2026-12-12T10:00:00Z'), 'u1', 'u1')).toBeUndefined();
    expect(confirmationProblem(started, at('2026-12-12T10:00:30Z'), 'u1', 'u1')).toBeUndefined();
    expect(confirmationProblem(started, at('2026-12-12T09:59:59Z'), 'u1', 'u1')).toEqual({ status: 401, error: 'that sign-in was made before this confirmation started; sign in again' });
    expect(confirmationProblem(started, undefined, 'u1', 'u1')).toEqual({ status: 401, error: 'root did not say when you signed in; sign in again' });
    expect(confirmationProblem(started, at('2026-12-12T10:00:30Z'), 'u1', undefined)).toEqual({ status: 403, error: 'this confirmation is for the person signed in here; sign in here first' });
    expect(confirmationProblem(started, at('2026-12-12T10:00:30Z'), 'u2', 'u1')).toEqual({ status: 403, error: 'this confirmation is for the person signed in here; sign in here first' });
  });
});

describe('root\'s own browser session vouching for a sign-in an app asked of it', () => {
  it('vouches when no age was asked, and otherwise only for a session signed in within it', () => {
    const now = Date.parse('2026-12-12T10:00:00Z');
    expect(webSessionVouches(undefined, now - 86_400_000, now)).toBe(true);
    expect(webSessionVouches(0, now - 1, now)).toBe(false);
    expect(webSessionVouches(60, now - 60_000, now)).toBe(true);
    expect(webSessionVouches(60, now - 60_001, now)).toBe(false);
  });

  it('asks the person again with a mark the web app reads, and keeps an ordinary resume as it was', () => {
    expect(resumeAt('/oidc/interaction/u1', false)).toBe('/?resume=%2Foidc%2Finteraction%2Fu1');
    expect(resumeAt('/oidc/interaction/u1', true)).toBe('/?resume=%2Foidc%2Finteraction%2Fu1&again=1');
  });
});
