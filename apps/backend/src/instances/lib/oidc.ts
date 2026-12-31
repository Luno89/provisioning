import crypto from 'crypto';
import { decodeJwt } from 'jose';
import { ignore } from '@koala/engine-core/failures';
import { claimsOf, shareFrom, shareKept, type ClaimedUser, type ProjectShare } from '../../platform/lib/permissions.js';
import type { Claim, RevokedBecause } from '../../platform/index.js';
import type { AppOnKoala, AppRoleChoice } from '../../accounts/index.js';
import { checkoutSourceOf } from './checkout-source.js';
import { kidOf, type IdentityKeyPair } from './identity-token.js';
import { routeUnproven, type InstanceRecord } from './instances.js';
import { installUnfinished } from './koala-installs.js';
import type { AccessEnded, OneSignInEnded } from './sign-in-state.js';
import { ACCESS_TOKEN_TYPE, CLI_CLIENT_ID, CLI_REDIRECT_HOST, CLI_REDIRECT_PATH, clientPrivateJwkOf, clientPublicJwkOf, koalaResourceOf, machineRegistration, METRICS_SCOPE, metricsClientIdOf, OIDC_PATH, TOKEN_EXCHANGE, type ClientPublicJwk } from '@koala/engine-core/root-client';

export { ACCESS_TOKEN_TYPE, OIDC_PATH, TOKEN_EXCHANGE };
export const INTERACTION_PATH = `${OIDC_PATH}/interaction`;
export const START_PATH = '/api/auth/oidc/start';
export const SIGN_IN_PATH = '/api/auth/sign-in';
export const CALLBACK_PATH = '/api/auth/oidc/callback';
export const BACKCHANNEL_PATH = '/api/auth/oidc/backchannel-logout';
export const KOALA_SCOPE = 'koala';
export const PROFILE_SCOPE = 'profile';
export const SERVICE_SCOPE = 'koala:service';
export const APP_SCOPE = 'koala:app';
export const SIGN_IN_SCOPES = ['openid', 'email', 'offline_access', KOALA_SCOPE] as const;
export const APP_SSO_SCOPES = ['openid', 'email', PROFILE_SCOPE, 'offline_access', KOALA_SCOPE] as const;
export const KOALA_CLAIMS = 'koala_claims';
export const CLAIMS_SECONDS = 20 * 60;
export const SESSION_SECONDS = 14 * 24 * 60 * 60;
export const SERVICE_TOKEN_SECONDS = 5 * 60;
export const APP_TOKEN_SECONDS = 15 * 60;
export const SIGNING_ALG = 'Ed25519';
export const RSA_SIGNING_ALG = 'RS256';
export const LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';
export const LOGOUT_TYP = 'logout+jwt';
export const LOGOUT_TOKEN_SECONDS = 120;
export const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
export const OWNER_TOKEN_TYPE = 'urn:koala:params:oauth:token-type:owner';
export const RUN_SCOPE = 'koala:run';
export const RUN_TOKEN_SECONDS = 5 * 60;
export const MACHINE_TOKEN_SECONDS = 5 * 60;
export const CLI_TOKEN_SCOPE = 'koala:cli';
export const CLI_TOKEN_SECONDS = 5 * 60;
export const DEVICE_CODE_SECONDS = 24 * 60 * 60;
export const CLI_SIGN_IN_ENDED = 'this sign-in of the CLI has ended at root; run koala login again';
export const ACCESS_JWT_TYP = 'at+jwt';
export const REGISTRATION_POLICY = 'koala-instance';
export const runResourceOf = koalaResourceOf;
export const appResourceOf = (instanceId: string, deploymentId: string): string => `urn:koala:app:${instanceId}:${deploymentId}`;

export type ClientKind = 'instance' | 'machine' | 'machine-metrics' | 'root-web' | 'app-api' | 'app-sso' | 'cli';

export interface RsaPrivateJwk {
  kty: 'RSA';
  kid: string;
  n: string;
  e: string;
  d: string;
  p: string;
  q: string;
  dp: string;
  dq: string;
  qi: string;
}

export interface AppOAuthClient {
  clientId: string;
  instanceId: string;
  deploymentId: string;
  ownerId: string;
  kind: 'app-api' | 'app-sso';
  name: string;
  appType?: string | undefined;
  secretEncrypted: string;
  authMethod?: 'client_secret_basic' | 'client_secret_post' | undefined;
  redirectUris?: string[] | undefined;
  projectId?: string | undefined;
  backchannelLogoutUri?: string | undefined;
  createdAt: string;
}

export interface AppSignInClientUpdate {
  redirectUris: string[];
  projectId: string | undefined;
  backchannelLogoutUri: string | undefined;
}

export interface AppLogoutWaiting {
  app: string;
  name: string;
  email?: string | undefined;
  why: RevokedBecause;
  since: string;
  attempts: number;
  lastError: string;
  lastTriedAt: string;
}

export const backchannelLogoutUriOf = (redirectUris: readonly string[], path: string | undefined): string | undefined =>
  path === undefined || redirectUris[0] === undefined ? undefined : `${new URL(redirectUris[0]).origin}${path}`;

export interface AppOAuthClientView {
  clientId: string;
  deploymentId: string;
  kind: 'app-api' | 'app-sso';
  name: string;
  appType?: string | undefined;
  redirectUris?: string[] | undefined;
  resource?: string | undefined;
  createdAt: string;
}

export function rsaPrivateJwkOf(pair: IdentityKeyPair): RsaPrivateJwk {
  const exported = pair.privateKey.export({ format: 'jwk' }) as Record<string, string>;
  return {
    kty: 'RSA',
    kid: pair.kid,
    n: exported.n!,
    e: exported.e!,
    d: exported.d!,
    p: exported.p!,
    q: exported.q!,
    dp: exported.dp!,
    dq: exported.dq!,
    qi: exported.qi!,
  };
}

export interface RegisteringClient {
  kind: 'instance' | 'machine';
  id: string;
}

export const REGISTERING_FIELD = { instance: 'instanceId', machine: 'deviceId' } as const satisfies Record<RegisteringClient['kind'], string>;

export function registeringOf(bound: Record<string, unknown> | undefined): RegisteringClient | undefined {
  if (typeof bound?.instanceId === 'string') return { kind: 'instance', id: bound.instanceId };
  if (typeof bound?.deviceId === 'string') return { kind: 'machine', id: bound.deviceId };
  return undefined;
}

export const ROOT_WEB_CLIENT = 'root-web';

export const ROOT_WEB_ID_TOKEN_CLAIMS = JSON.stringify({ id_token: { sid: null } });

export const CLI_CLIENT = CLI_CLIENT_ID;

export const CLI_REDIRECT = `${CLI_REDIRECT_HOST}${CLI_REDIRECT_PATH}`;

export const CLI_NAME = 'The Koala CLI';

export const cliMetadata = (): Record<string, unknown> => ({
  client_id: CLI_CLIENT,
  client_name: CLI_NAME,
  application_type: 'native',
  redirect_uris: [CLI_REDIRECT],
  grant_types: ['authorization_code', 'refresh_token', DEVICE_GRANT, TOKEN_EXCHANGE],
  response_types: ['code'],
  scope: SIGN_IN_SCOPES.join(' '),
  token_endpoint_auth_method: 'none',
  id_token_signed_response_alg: SIGNING_ALG,
  koala_kind: 'cli',
});

export type PublicJwk = ClientPublicJwk;

export interface SignInKey {
  jwk: PublicJwk;
  since: string;
}

export interface ClientRegistration {
  clientId: string;
  kind: ClientKind;
  url: string;
  key: PublicJwk;
  owner?: string | undefined;
}

export const publicJwkOf = (keys: IdentityKeyPair): PublicJwk => clientPublicJwkOf(keys);

export const privateJwkOf = (keys: IdentityKeyPair): ReturnType<typeof clientPrivateJwkOf> => clientPrivateJwkOf(keys);

export const publicJwkShaped = (value: unknown): value is PublicJwk => {
  const jwk = value as Partial<PublicJwk> | undefined;
  if (jwk?.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string' || typeof jwk.kid !== 'string') return false;
  try {
    const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, format: 'jwk' });
    return kidOf(key) === jwk.kid;
  } catch {
    return false;
  }
};

const origin = (url: string): string => url.replace(/\/+$/, '');

export function clientMetadata(client: ClientRegistration): Record<string, unknown> {
  const base = origin(client.url);
  return {
    client_id: client.clientId,
    redirect_uris: [`${base}${CALLBACK_PATH}`],
    grant_types: ['authorization_code', 'refresh_token', 'client_credentials', TOKEN_EXCHANGE],
    response_types: ['code'],
    scope: [...SIGN_IN_SCOPES, SERVICE_SCOPE, RUN_SCOPE].join(' '),
    token_endpoint_auth_method: 'private_key_jwt',
    token_endpoint_auth_signing_alg: SIGNING_ALG,
    id_token_signed_response_alg: SIGNING_ALG,
    jwks: { keys: [{ ...client.key, alg: SIGNING_ALG, use: 'sig' }] },
    post_logout_redirect_uris: [`${base}/`],
    backchannel_logout_uri: `${base}${BACKCHANNEL_PATH}`,
    backchannel_logout_session_required: true,
    koala_kind: client.kind,
    ...(client.owner ? { koala_owner: client.owner } : {}),
  };
}

export const rootWebMetadata = (publicUrl: string, key: PublicJwk): Record<string, unknown> => {
  const base = origin(publicUrl);
  return {
    client_id: ROOT_WEB_CLIENT,
    redirect_uris: [`${base}${CALLBACK_PATH}`],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    scope: SIGN_IN_SCOPES.join(' '),
    token_endpoint_auth_method: 'private_key_jwt',
    token_endpoint_auth_signing_alg: SIGNING_ALG,
    id_token_signed_response_alg: SIGNING_ALG,
    jwks: { keys: [{ ...key, alg: SIGNING_ALG, use: 'sig' }] },
    post_logout_redirect_uris: [`${base}/`],
    koala_kind: 'root-web',
  };
};

export interface KeptRootSession {
  session: string;
  grant: string;
  grantId: string;
}

export function keptRootSession(sessions: ReadonlyArray<{ id: string; payload: Record<string, unknown> | undefined }>, rootSid: string | undefined): KeptRootSession | undefined {
  if (!rootSid) return undefined;
  for (const { id, payload } of sessions) {
    const web = (payload?.authorizations as Record<string, { sid?: unknown; grantId?: unknown } | undefined> | undefined)?.[ROOT_WEB_CLIENT];
    if (web?.sid === rootSid && typeof web.grantId === 'string') return { session: id, grant: `Grant:${web.grantId}`, grantId: web.grantId };
  }
  return undefined;
}

export function extendedPayload(payload: Record<string, unknown> | undefined, seconds: number, nowMs: number): Record<string, unknown> | undefined {
  const now = Math.floor(nowMs / 1000);
  if (!payload || (typeof payload.exp === 'number' && payload.exp <= now)) return undefined;
  return payload.exp === undefined ? payload : { ...payload, exp: now + seconds };
}

export const instanceClient = (instance: Pick<InstanceRecord, 'id' | 'ownerId' | 'url' | 'signIn'>): ClientRegistration | undefined =>
  instance.signIn && instance.url ? { clientId: instance.id, kind: 'instance', url: instance.url, key: instance.signIn.jwk, owner: instance.ownerId } : undefined;

export const machineClientMetadata = (machine: { id: string; ownerId: string; key: PublicJwk; previous?: PublicJwk | undefined }): Record<string, unknown> => ({
  ...machineRegistration(machine.key),
  ...(machine.previous ? { jwks: { keys: [machine.key, machine.previous].map((key) => (machineRegistration(key).jwks as { keys: unknown[] }).keys[0]) } } : {}),
  client_id: machine.id,
  koala_kind: 'machine',
  koala_owner: machine.ownerId,
});

function basicPartOf(authorization: string | undefined, part: 'id' | 'secret'): string | undefined {
  const [scheme, encoded] = (authorization ?? '').split(' ');
  if (scheme?.toLowerCase() !== 'basic' || !encoded) return undefined;
  const basic = Buffer.from(encoded, 'base64').toString('utf8');
  const colon = basic.indexOf(':');
  if (colon === -1) return undefined;
  try {
    return decodeURIComponent((part === 'id' ? basic.slice(0, colon) : basic.slice(colon + 1)).replace(/\+/g, '%20'));
  } catch {
    return undefined;
  }
}

export const basicSecretOf = (authorization: string | undefined): string | undefined => basicPartOf(authorization, 'secret');

export interface TokenRequestSeen {
  clientId?: string | undefined;
  params?: Record<string, unknown> | undefined;
  authorization?: string | undefined;
}

const assertedClientOf = (assertion: unknown): string | undefined => {
  if (typeof assertion !== 'string') return undefined;
  try {
    return decodeJwt(assertion).sub;
  } catch (err) {
    return ignore('an assertion root cannot read names no client, and the refusal is told without one')(err);
  }
};

export function refusedClientOf(seen: TokenRequestSeen): string | undefined {
  const named = seen.params?.client_id;
  return seen.clientId ?? (typeof named === 'string' && named ? named : undefined) ?? basicPartOf(seen.authorization, 'id') ?? assertedClientOf(seen.params?.client_assertion);
}

export interface TokenRefusal {
  error?: unknown;
  error_description?: unknown;
  error_detail?: unknown;
  message?: unknown;
}

const said = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

export function tokenRefusalLine(clientId: string | undefined, refusal: TokenRefusal): string {
  const error = said(refusal.error) ?? said(refusal.message) ?? 'an error it did not name';
  const description = said(refusal.error_description);
  const detail = said(refusal.error_detail);
  return `[sign-in] root refused ${clientId ?? 'a client that named no id'} at its token endpoint: ${error}${description ? ` (${description})` : ''}${detail ? `: ${detail}` : ''}`;
}

export const metricsClientMetadata = (machine: { id: string; ownerId: string; secret: string }): Record<string, unknown> => ({
  client_id: metricsClientIdOf(machine.id),
  client_secret: machine.secret,
  token_endpoint_auth_method: 'client_secret_basic',
  grant_types: ['client_credentials'],
  response_types: [],
  redirect_uris: [],
  scope: METRICS_SCOPE,
  koala_kind: 'machine-metrics',
  koala_owner: machine.ownerId,
});

export const appApiClientMetadata = (client: { clientId: string; ownerId: string; instanceId: string; deploymentId: string; secret: string; authMethod?: 'client_secret_basic' | 'client_secret_post' | undefined }): Record<string, unknown> => ({
  client_id: client.clientId,
  client_secret: client.secret,
  token_endpoint_auth_method: client.authMethod ?? 'client_secret_basic',
  grant_types: ['client_credentials'],
  response_types: [],
  redirect_uris: [],
  scope: APP_SCOPE,
  koala_kind: 'app-api',
  koala_owner: client.ownerId,
  koala_instance: client.instanceId,
  koala_deployment: client.deploymentId,
});

export const appSsoClientMetadata = (client: { clientId: string; ownerId: string; instanceId: string; deploymentId: string; appType?: string | undefined; projectId?: string | undefined; secret: string; redirectUris: readonly string[]; backchannelLogoutUri?: string | undefined; authMethod?: 'client_secret_basic' | 'client_secret_post' | undefined; signingAlg?: 'RS256' | 'Ed25519' | undefined }): Record<string, unknown> => ({
  client_id: client.clientId,
  client_secret: client.secret,
  token_endpoint_auth_method: client.authMethod ?? 'client_secret_basic',
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  redirect_uris: [...client.redirectUris],
  scope: APP_SSO_SCOPES.join(' '),
  id_token_signed_response_alg: client.signingAlg ?? RSA_SIGNING_ALG,
  koala_kind: 'app-sso',
  koala_owner: client.ownerId,
  koala_instance: client.instanceId,
  koala_deployment: client.deploymentId,
  ...(client.appType ? { koala_app_type: client.appType } : {}),
  ...(client.projectId ? { koala_project: client.projectId } : {}),
  ...(client.backchannelLogoutUri ? { backchannel_logout_uri: client.backchannelLogoutUri, backchannel_logout_session_required: false } : {}),
});

export function signInRefusal(client: { kind: ClientKind; owner?: string | undefined; deploymentId?: string | undefined }, accountId: string, shares: SharesAt = NO_SHARES): string | undefined {
  if (client.kind === 'machine' || client.kind === 'machine-metrics') return 'a machine signs no one in';
  if (client.kind === 'app-api') return 'an API client signs no one into a browser';
  if (client.kind === 'instance' && client.owner !== accountId && shares.projects.length === 0 && shares.apps.length === 0) return INSTANCE_OF_ANOTHER;
  if (client.kind === 'app-sso' && client.owner !== accountId && !shares.apps.some((share) => share.app === client.deploymentId)) return APP_NOT_SHARED;
  return undefined;
}

export const APP_NOT_SHARED = 'this app is not shared with you';

export const SIGN_IN_KEY_NOT_NAMED = {
  instance: 'your Koala has not registered at root yet; it does so as it starts, with the code root gave it when it was put on your machine',
} as const;

export const ADDRESS_NOT_HEARD = {
  instance: 'your Koala has registered at root; root lets it in once your machine has told root the address Koala answers at, as putting Koala on it finishes',
} as const;

export const REGISTRATION_REFUSED = 'root refused this instance\'s registration code (it was used, or a newer one replaced it), and does not know its key: run the command from Machines again on the machine that holds your Koala';

export const registeredKeyOf = (metadata: Record<string, unknown>): PublicJwk | undefined => {
  const keys = (metadata.jwks as { keys?: unknown } | undefined)?.keys;
  if (!Array.isArray(keys) || keys.length !== 1) return undefined;
  const { kty, crv, x, kid } = (keys[0] ?? {}) as Partial<PublicJwk>;
  const key = { kty, crv, x, kid };
  return publicJwkShaped(key) ? key : undefined;
};

export const registrationMetadata = (client: Omit<ClientRegistration, 'clientId'>): Record<string, unknown> => {
  const { client_id: _id, ...metadata } = clientMetadata({ ...client, clientId: '' });
  return metadata;
};

export const notAnsweringYet = (url: string, why: string | undefined): string =>
  `root has not reached your Koala at ${url} yet; it sends you on once your Koala answers there${why ? ` (the last try: ${why})` : ''}`;

export const signInWaitingFor = (instance: Pick<InstanceRecord, 'signIn' | 'url' | 'machine' | 'meshRefusal' | 'meshIp' | 'route'>): string | undefined => {
  if (instance.meshRefusal) return `your Koala's machine${instance.machine ? ` ${instance.machine}` : ''} is not on your private network: ${instance.meshRefusal.reason}`;
  if (!instance.signIn) return SIGN_IN_KEY_NOT_NAMED.instance;
  if (!instance.url) return ADDRESS_NOT_HEARD.instance;
  if (!routeUnproven(instance)) return undefined;
  return notAnsweringYet(instance.url, instance.route?.meshIp === instance.meshIp ? instance.route?.why : undefined);
};

export type ClientAt = { client: ClientRegistration } | { waiting: string } | undefined;

export function clientAt(instance: Pick<InstanceRecord, 'id' | 'ownerId' | 'url' | 'signIn' | 'install'> | undefined): ClientAt {
  if (!instance) return undefined;
  const client = instanceClient(instance);
  if (client) return { client };
  const waiting = signInWaitingFor(instance);
  return instance.signIn && waiting && installUnfinished(instance.install) ? { waiting } : undefined;
}

export const INSTANCE_OF_ANOTHER = 'this instance belongs to someone else';

export type ProjectShareOn = { project: string } & ProjectShare;

export interface AppShareOn {
  app: string;
  as: string;
}

export interface SharesAt {
  projects: readonly ProjectShareOn[];
  apps: readonly AppShareOn[];
}

export const NO_SHARES: SharesAt = { projects: [], apps: [] };

export const projectAppShares = (clients: readonly Pick<AppOAuthClient, 'kind' | 'deploymentId' | 'appType' | 'projectId'>[], projects: readonly string[], adminOf: (appType: string | undefined) => string | undefined): AppShareOn[] =>
  clients.flatMap((client) => {
    const admin = client.kind === 'app-sso' && client.projectId !== undefined && projects.includes(client.projectId) ? adminOf(client.appType) : undefined;
    return admin === undefined ? [] : [{ app: client.deploymentId, as: admin }];
  });

export const withOwnAppShares = (fromProjects: readonly AppShareOn[], own: readonly AppShareOn[]): AppShareOn[] =>
  [...own, ...fromProjects.filter((share) => !own.some((held) => held.app === share.app))];

const originOf = (uri: string | undefined): string | undefined => (uri ? new URL(uri).origin : undefined);

export const appsOnKoala = (clients: readonly Pick<AppOAuthClient, 'kind' | 'deploymentId' | 'name' | 'appType' | 'projectId' | 'redirectUris'>[], rolesOf: (appType: string | undefined) => AppRoleChoice | undefined): AppOnKoala[] =>
  clients.flatMap((client) => {
    const choice = client.kind === 'app-sso' ? rolesOf(client.appType) : undefined;
    if (!choice) return [];
    const address = originOf(client.redirectUris?.[0]);
    return [{ app: client.deploymentId, name: client.name, ...(client.projectId ? { projectId: client.projectId } : {}), normal: choice.normal, admin: choice.admin, choices: [...choice.choices], ...(address ? { address } : {}) }];
  });

const sharedClaims = (client: { kind: ClientKind }, shares: SharesAt): Claim[] => [
  ...(client.kind === 'instance' ? shares.projects.map(({ project, ...share }): Claim => ({ role: 'collaborator', project, ...shareKept(share) })) : []),
  ...(client.kind === 'instance' || client.kind === 'app-sso' ? shares.apps.map(({ app, as }): Claim => ({ role: 'app', app, as })) : []),
];

export const claimsFor = (user: ClaimedUser, client: { kind: ClientKind; owner?: string | undefined }, shares: SharesAt = NO_SHARES): Claim[] =>
  client.kind === 'root-web' || client.kind === 'cli'
    ? claimsOf(user, { role: 'root' })
    : [...claimsOf(user, { role: 'instance', instanceOwnerId: client.owner }), ...sharedClaims(client, shares)];

const collaboratorShaped = (claim: { project?: unknown; as?: unknown; plus?: unknown; minus?: unknown }): boolean =>
  typeof claim.project === 'string' && shareFrom(claim) !== undefined;

export const CLAIM_ROLES: readonly Claim['role'][] = ['person', 'operator', 'instance-owner', 'space-of', 'collaborator', 'app'];

export const claimsShaped = (value: unknown): value is Claim[] =>
  Array.isArray(value) && value.every((claim) => {
    const role = (claim as { role?: unknown } | undefined)?.role;
    if (role === 'space-of') return typeof (claim as { person?: unknown }).person === 'string';
    if (role === 'collaborator') return collaboratorShaped(claim as { project?: unknown });
    if (role === 'app') return typeof (claim as { app?: unknown }).app === 'string' && typeof (claim as { as?: unknown }).as === 'string';
    return role === 'person' || role === 'operator' || role === 'instance-owner';
  });

export const admittedTo = (owner: string | undefined, subject: string, claims: readonly Claim[]): string | undefined =>
  subject === owner || claims.some((claim) => claim.role === 'collaborator' || claim.role === 'app') ? undefined : INSTANCE_OF_ANOTHER;

export const holdsOnlyApps = (owner: string | undefined, subject: string, claims: readonly Claim[]): boolean =>
  subject !== owner && claims.some((claim) => claim.role === 'app') && !claims.some((claim) => claim.role === 'collaborator');

export const NO_KOALA_FOR_THE_CLI = 'root knows no Koala by that id that is yours or shared with you';

export const ONLY_APPS_FOR_THE_CLI = 'only apps on that Koala are shared with you, and you use those in your browser: open them from root';

export const cliRefusal = (owner: string | undefined, subject: string, claims: readonly Claim[]): string | undefined => {
  if (admittedTo(owner, subject, claims)) return NO_KOALA_FOR_THE_CLI;
  return holdsOnlyApps(owner, subject, claims) ? ONLY_APPS_FOR_THE_CLI : undefined;
};

export interface LogoutClaims {
  iss: string;
  aud: string;
  sub: string;
  iat: number;
  exp: number;
  jti: string;
  events: Record<string, Record<string, never>>;
  sid?: string;
  koala_revoked_at?: string;
  koala_why?: RevokedBecause;
  koala_project?: string;
  koala_app?: string;
  koala_left?: true;
}

export const logoutClaims = (issuer: string, clientId: string, revoked: { subject: string } & ((AccessEnded & { at: string }) | (OneSignInEnded & { at?: string })), now: number): LogoutClaims => ({
  iss: issuer,
  aud: clientId,
  sub: revoked.subject,
  iat: now,
  exp: now + LOGOUT_TOKEN_SECONDS,
  jti: crypto.randomUUID(),
  events: { [LOGOUT_EVENT]: {} },
  ...(revoked.why === undefined ? { sid: revoked.signIn } : {
    koala_revoked_at: revoked.at,
    koala_why: revoked.why,
    ...(revoked.projectId ? { koala_project: revoked.projectId } : {}),
    ...(revoked.appId ? { koala_app: revoked.appId } : {}),
    ...(revoked.left ? { koala_left: true as const } : {}),
  }),
});

export const safeNextPath = (next: unknown): string | undefined =>
  typeof next === 'string' && /^\/[^/\\]/.test(next) && !/[\r\n]/.test(next) ? next : undefined;

export function confirmationProblem(startedAt: number, authTime: unknown, sub: string, heldSub: string | undefined): { status: 401 | 403; error: string } | undefined {
  if (heldSub === undefined || heldSub !== sub) return { status: 403, error: 'this confirmation is for the person signed in here; sign in here first' };
  if (typeof authTime !== 'number') return { status: 401, error: 'root did not say when you signed in; sign in again' };
  if (authTime < Math.floor(startedAt / 1000)) return { status: 401, error: 'that sign-in was made before this confirmation started; sign in again' };
  return undefined;
}

export const CONFIRMING_MAX_AGE = 1;

export const webSessionVouches =(maxAge: number | undefined, sessionAt: number, now: number): boolean =>
  maxAge === undefined || now - sessionAt <= maxAge * 1000;

export const resumeAt = (interaction: string, again: boolean): string =>
  `/?${new URLSearchParams({ resume: interaction, ...(again ? { again: '1' } : {}) }).toString()}`;

type RequestHeaders = Readonly<Record<string, string | string[] | undefined>>;

export function asIssuerRequest(issuer: string, headers: RequestHeaders, proxied: boolean, remoteAddress: string | undefined): Record<string, string | string[]> {
  const origin = new URL(issuer);
  const forwardedFor = proxied ? headers['x-forwarded-for'] : remoteAddress;
  return {
    'x-forwarded-host': origin.host,
    'x-forwarded-proto': origin.protocol.replace(/:$/, ''),
    ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}),
  };
}

export const LOGOUT_SCRIPT_FILE = '/logout.js';

export const LOGOUT_SCRIPT_PATH = `${OIDC_PATH}${LOGOUT_SCRIPT_FILE}`;

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function vlq(value: number): string {
  let rest = value < 0 ? (-value << 1) | 1 : value << 1;
  let out = '';
  do {
    const digit = rest & 31;
    rest >>>= 5;
    out += BASE64[rest > 0 ? digit | 32 : digit];
  } while (rest > 0);
  return out;
}

function sameMappings(text: string): string {
  let line = 0;
  let column = 0;
  return text.split('\n').map((content, at) => Array.from({ length: content.length }, (_, col) => {
    const segment = `${vlq(col === 0 ? 0 : 1)}${vlq(0)}${vlq(at - line)}${vlq(col - column)}`;
    line = at;
    column = col;
    return segment;
  }).join(',')).join(';');
}

export function servedScript(text: string, path: string): string {
  const map = { version: 3, sources: [checkoutSourceOf(path)], names: [], mappings: sameMappings(text) };
  return `${text}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}\n`;
}

export const logoutPage = (form: string): string =>
  `<!doctype html><meta charset="utf-8"><title>Signing out of Koala</title><body style="font-family:system-ui;padding:2rem">${form.replace('</form>', '<input type="hidden" name="logout" value="yes"/></form>')}<p>Signing this browser out of Koala…</p><script src="${LOGOUT_SCRIPT_PATH}"></script></body>`;
