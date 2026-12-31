import crypto from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import type { Request as Asked, Response as Answer } from 'express';
import Provider, { errors, type Adapter, type AdapterPayload, type ClientMetadata, type Configuration, type InteractionResults, type KoaContextWithOIDC, type ResourceServer } from 'oidc-provider';
import { machinesKoalaOf } from '../lib/instances.js';
import { decodeProtectedHeader, SignJWT } from 'jose';
import { BROWSER_ONLY_AT_ROOT, CLI_REACHES_AT_ROOT } from '../lib/cli-reaches.js';
import { appRoleOf, asPerson, decryptValue, encryptValue, formActionAlso, reaches, reopening, sharedInviteOf, shareKept, type AccessRevoked, type BearerSignIn, type Claim, type SharedThing, type Database, type Reopening, type SecretKey, type Watching } from '../../platform/index.js';
import type { IdentityKeyPair } from '../lib/identity-token.js';
import {
  ACCESS_TOKEN_TYPE, APP_SCOPE, APP_SSO_SCOPES, APP_TOKEN_SECONDS, appApiClientMetadata, appResourceOf, appSsoClientMetadata, basicSecretOf, CLI_CLIENT, CLI_NAME,CLI_SIGN_IN_ENDED, CLI_TOKEN_SCOPE, CLI_TOKEN_SECONDS, CLAIMS_SECONDS, clientAt, cliMetadata, cliRefusal, clientMetadata, claimsFor, DEVICE_CODE_SECONDS, instanceClient, INTERACTION_PATH, KOALA_CLAIMS, NO_KOALA_FOR_THE_CLI, KOALA_SCOPE, LOGOUT_TYP, MACHINE_TOKEN_SECONDS, OWNER_TOKEN_TYPE, PROFILE_SCOPE, RSA_SIGNING_ALG, rsaPrivateJwkOf, RUN_SCOPE, RUN_TOKEN_SECONDS, runResourceOf, TOKEN_EXCHANGE,
  logoutClaims, logoutPage, privateJwkOf, registeredKeyOf, REGISTRATION_POLICY, rootWebMetadata, type AppLogoutWaiting, type AppOAuthClient, type AppOAuthClientView, type PublicJwk, SERVICE_SCOPE, SERVICE_TOKEN_SECONDS, SESSION_SECONDS, SIGN_IN_SCOPES, SIGNING_ALG, signInRefusal,
  appsOnKoala, machineClientMetadata, metricsClientMetadata, NO_SHARES, projectAppShares, refusedClientOf, tokenRefusalLine, webSessionVouches, withOwnAppShares, type AppShareOn, type AppSignInClientUpdate, type ProjectShareOn, type SharesAt, type TokenRefusal, type ClientAt, type ClientKind, type ClientRegistration, type RegisteringClient, type SignInKey,
} from '../lib/oidc.js';
import { MACHINE_SCOPE, machineKeyEnds, machineOfMetricsClient, METRICS_CLIENT_FIELDS, METRICS_SCOPE, metricsClientIdOf, type KeyReplacement } from '@koala/engine-core/root-client';
import { deviceCodePage, deviceConfirmPage, deviceDonePage, programApprovalPage } from '../lib/device-pages.js';
import type { LocalAgentDeviceMetadata, Share, UserMetadata } from '../../platform/index.js';
import type { AppOnKoala, AppRoleChoice, SignedInKoala, SignInsSeen } from '../../accounts/index.js';
import type { AccessEnded, LogoutDelivery, OneSignInEnded } from '../lib/sign-in-state.js';
import type { InstanceReach } from './InstanceReach.js';
import { appRoleClaimNames, appRoleClaims, appRolesOf, isBuiltInPkceExempt } from '../../infrastructure/index.js';

type Store = Pick<Database, 'instances' | 'accounts' | 'machines'>;

export interface RootProviderSettings {
  issuer: string;
  signing: IdentityKeyPair;
  appSigning?: IdentityKeyPair | undefined;
  appSigningPrevious?: readonly IdentityKeyPair[] | undefined;
  cookieKey: string;
  proxied: boolean;
  reach: InstanceReach;
  web: { publicUrl: string; key: PublicJwk };
  dataKey: SecretKey;
  machineTokens: MachineTokens;
  signIns: SignInsSeen;
}

export interface MachineTokens {
  issued(machine: LocalAgentDeviceMetadata): Promise<void>;
}

export interface ServiceCaller {
  clientId: string;
  kind: 'instance';
  until: number;
}

const MACHINE_KEY_CLAIM = 'koala_key';

export interface MachineCaller {
  deviceId: string;
  ownerId: string;
  until: number;
  keyEnds: number;
}

interface KoalaClient {
  clientId: string;
  koala_kind?: ClientKind;
  koala_owner?: string;
  koala_instance?: string;
  koala_deployment?: string;
  koala_app_type?: string;
  koala_project?: string;
}

const KNOWN_KINDS = new Set<ClientKind>(['instance', 'machine', 'machine-metrics', 'root-web', 'app-api', 'app-sso', 'cli']);

const kindOf = (client: unknown): { kind: ClientKind; owner?: string | undefined; instanceId?: string | undefined; deploymentId?: string | undefined; appType?: string | undefined; projectId?: string | undefined } => {
  const known = client as KoalaClient;
  if (!known.koala_kind || !KNOWN_KINDS.has(known.koala_kind)) throw new errors.InvalidClient(`root does not know what kind of client ${known.clientId} is`);
  return { kind: known.koala_kind, owner: known.koala_owner, instanceId: known.koala_instance, deploymentId: known.koala_deployment, appType: known.koala_app_type, projectId: known.koala_project };
};

const appAdminOf = (appType: string | undefined): string | undefined => appRolesOf(appType)?.admin;

const hearsLogout = (client: AppOAuthClient): boolean => client.backchannelLogoutUri !== undefined;

const appRoleChoiceOf = (appType: string | undefined): AppRoleChoice | undefined => {
  const roles = appRolesOf(appType);
  return roles ? { normal: roles.normal, admin: roles.admin, choices: Object.keys(roles.values) } : undefined;
};

const roleClaimsAt = (client: { kind: ClientKind; appType?: string | undefined; deploymentId?: string | undefined } | undefined, shares: SharesAt): Readonly<Record<string, string | readonly string[]>> => {
  if (client?.kind !== 'app-sso') return {};
  const share = shares.apps.find((held) => held.app === client.deploymentId);
  return (share && appRoleClaims(client.appType, share.as)) ?? {};
};

const ssoClaimNames = (appType: string | undefined): string[] => {
  const roles = appRolesOf(appType);
  return ['email', 'email_verified', 'name', 'preferred_username', KOALA_CLAIMS, ...(roles ? [roles.claim] : [])];
};

const grantsSignIn = (grant: InstanceType<Provider['Grant']>, client: { kind: ClientKind; appType?: string | undefined }): void => {
  const scopes: readonly string[] = client.kind === 'app-sso' ? APP_SSO_SCOPES : SIGN_IN_SCOPES;
  grant.addOIDCScope(scopes.filter((scope) => client.kind === 'cli' || scope !== 'offline_access').join(' '));
  grant.addOIDCClaims(client.kind === 'app-sso' ? ssoClaimNames(client.appType) : ['email', 'email_verified', KOALA_CLAIMS]);
};

const metricsClientIssued =(deviceId: string, waiting?: string): Record<string, string> => ({
  [METRICS_CLIENT_FIELDS.id]: metricsClientIdOf(deviceId),
  [METRICS_CLIENT_FIELDS.secret]: waiting ?? crypto.randomBytes(32).toString('base64url'),
});

const rotating = (): boolean => Boolean(Provider.ctx?.oidc?.entities?.RegistrationAccessToken);

const assertionOf = (ctx: KoaContextWithOIDC | undefined): string | undefined => {
  const assertion = (ctx?.oidc?.params as { client_assertion?: unknown } | undefined)?.client_assertion;
  return typeof assertion === 'string' ? assertion : undefined;
};

const assertionKid = (ctx: KoaContextWithOIDC | undefined): string | undefined => {
  const assertion = assertionOf(ctx);
  return assertion === undefined ? undefined : decodeProtectedHeader(assertion).kid;
};

export type InteractionHeld = Record<string, unknown>;

type InteractionDetails = Awaited<ReturnType<Provider['interactionDetails']>>;

const REFUSED_AT_ROOT = "the sign-in was refused on root's page";

export interface PendingInteraction {
  uid: string;
  held: InteractionHeld;
}

export class RootProvider {
  readonly provider: Provider;
  private readonly cliTokenClaims = new WeakMap<object, Record<string, unknown>>();
  private delivering: Promise<void> | undefined;
  private again: Reopening | undefined;
  private nextDelivery: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly settings: RootProviderSettings,
    private readonly store: Store,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.provider = new Provider(settings.issuer, this.configuration());
    this.provider.proxy = true;
    this.provider.on('grant.error', (ctx: KoaContextWithOIDC, refusal: TokenRefusal) => {
      console.warn(tokenRefusalLine(refusedClientOf({ clientId: ctx.oidc?.client?.clientId, params: ctx.oidc?.params as Record<string, unknown> | undefined, authorization: ctx.get('authorization') }), refusal));
    });
    this.provider.on('grant.revoked', (ctx: KoaContextWithOIDC, grantId: string) => { this.cliGrantGone(ctx, grantId); });
    this.provider.use((ctx: KoaContextWithOIDC, next) => next().then(() => this.codeIssued(ctx)));
    this.provider.registerGrantType(TOKEN_EXCHANGE, (ctx) => this.exchange(ctx), ['subject_token', 'subject_token_type', 'resource', 'koala_run', 'koala_space']);
  }

  private runServer(resource: string): InstanceType<Provider['ResourceServer']> {
    return new this.provider.ResourceServer(resource, { audience: resource, scope: RUN_SCOPE, accessTokenFormat: 'jwt', accessTokenTTL: RUN_TOKEN_SECONDS, jwt: { sign: { alg: SIGNING_ALG } } });
  }

  private cliServer(resource: string): InstanceType<Provider['ResourceServer']> {
    return new this.provider.ResourceServer(resource, { audience: resource, scope: CLI_TOKEN_SCOPE, accessTokenFormat: 'jwt', accessTokenTTL: CLI_TOKEN_SECONDS, jwt: { sign: { alg: SIGNING_ALG } } });
  }

  private async cliSignIn(token: string): Promise<{ user: UserMetadata; grantId: string } | undefined> {
    const held = await this.provider.AccessToken.find(token);
    if (!held?.grantId || held.isExpired || held.clientId !== CLI_CLIENT) return undefined;
    const grant = await this.provider.Grant.find(held.grantId);
    const user = await this.store.accounts.getUserById(held.accountId);
    return grant && !grant.isExpired && user && !user.removal ? { user, grantId: held.grantId } : undefined;
  }

  async cliBearer(token: string, asked: { method: string; path: string }): Promise<BearerSignIn> {
    const signedIn = await this.cliSignIn(token);
    if (!signedIn) return { refused: CLI_SIGN_IN_ENDED };
    if (!CLI_REACHES_AT_ROOT.some((entry) => reaches(entry, asked.method, asked.path))) return { forbidden: BROWSER_ONLY_AT_ROOT };
    return { user: signedIn.user, principal: asPerson(signedIn.user.id) };
  }

  private async cliClaimsAt(resource: unknown, user: UserMetadata): Promise<Claim[]> {
    const instance = (await this.store.instances.getInstances()).find((candidate) => runResourceOf(candidate.id) === resource);
    if (!instance) throw new errors.InvalidTarget(NO_KOALA_FOR_THE_CLI);
    const at = { kind: 'instance', owner: instance.ownerId } as const;
    const claims = claimsFor(user, at, await this.sharesAt({ clientId: instance.id, koala_kind: at.kind, koala_owner: at.owner } as KoalaClient, user.id));
    const refused = cliRefusal(instance.ownerId, user.id, claims);
    if (refused) throw new errors.InvalidTarget(refused);
    return claims;
  }

  async resourceServerInfo(indicator: string, client: unknown): Promise<ResourceServer> {
    const kind = kindOf(client);
    if (kind.kind === 'app-sso') {
      throw new errors.InvalidTarget('an app sign-in client takes no resource tokens');
    }
    if (kind.kind === 'app-api') {
      if (!kind.instanceId || !kind.deploymentId || indicator !== appResourceOf(kind.instanceId, kind.deploymentId)) {
        throw new errors.InvalidTarget('an app API client takes tokens only for its own app');
      }
      return { audience: indicator, scope: APP_SCOPE, accessTokenFormat: 'jwt', accessTokenTTL: APP_TOKEN_SECONDS, jwt: { sign: { alg: SIGNING_ALG } } };
    }
    if (kind.kind === 'machine' || kind.kind === 'machine-metrics') {
      const koala = kind.owner ? machinesKoalaOf(await this.store.instances.getInstances(kind.owner)) : undefined;
      if (!koala || indicator !== runResourceOf(koala.id)) throw new errors.InvalidTarget('a machine takes tokens only for its owner\'s Koala');
      return { audience: indicator, scope: kind.kind === 'machine' ? MACHINE_SCOPE : METRICS_SCOPE, accessTokenFormat: 'jwt', accessTokenTTL: MACHINE_TOKEN_SECONDS, jwt: { sign: { alg: SIGNING_ALG } } };
    }
    if (kind.kind === 'cli') throw new errors.InvalidTarget('the CLI signs in to root, and takes a Koala\'s token only in exchange for its own');
    if (indicator !== runResourceOf((client as KoalaClient).clientId)) throw new errors.InvalidTarget('root serves no such resource');
    return { audience: indicator, scope: RUN_SCOPE, accessTokenFormat: 'jwt', accessTokenTTL: RUN_TOKEN_SECONDS, jwt: { sign: { alg: SIGNING_ALG } } };
  }

  private async projectsOn(instanceId: string, accountId: string): Promise<ProjectShareOn[]> {
    return (await this.store.accounts.shares({ personId: accountId })).filter((share) => share.instanceId === instanceId && share.to.kind === 'project').map((share) => ({ project: share.to.id, ...shareKept(share) }));
  }

  private async appsSharedOn(instanceId: string, accountId: string): Promise<AppShareOn[]> {
    return (await this.store.accounts.shares({ personId: accountId })).filter((share) => share.instanceId === instanceId && share.to.kind === 'app').map((share) => ({ app: share.to.id, as: appRoleOf(share) }));
  }

  private async sharesAt(client: { clientId: string }, accountId: string): Promise<SharesAt> {
    const kind = kindOf(client);
    if (kind.kind === 'instance') {
      if (kind.owner === accountId) return NO_SHARES;
      const projects = await this.projectsOn(client.clientId, accountId);
      const fromProjects = projectAppShares(await this.store.instances.getAppClients(client.clientId), projects.map((share) => share.project), appAdminOf);
      return { projects, apps: withOwnAppShares(fromProjects, await this.appsSharedOn(client.clientId, accountId)) };
    }
    if (kind.kind !== 'app-sso' || !kind.instanceId || !kind.deploymentId) return NO_SHARES;
    const admin = appAdminOf(kind.appType);
    if (kind.owner === accountId) return { projects: [], apps: admin === undefined ? [] : [{ app: kind.deploymentId, as: admin }] };
    const projects = (await this.projectsOn(kind.instanceId, accountId)).map((share) => share.project);
    const fromProjects = projectAppShares([{ kind: 'app-sso', deploymentId: kind.deploymentId, appType: kind.appType, projectId: kind.projectId }], projects, appAdminOf);
    const own = (await this.appsSharedOn(kind.instanceId, accountId)).filter((share) => share.app === kind.deploymentId);
    return { projects: [], apps: withOwnAppShares(fromProjects, own) };
  }

  private async used(grantId: string): Promise<void> {
    await Promise.all(['Grant', 'KoalaRun'].map((model) => this.store.instances.oidcExtend(model, grantId, SESSION_SECONDS)));
  }

  private async liveSignIn(accountId: string, clientId: string): Promise<boolean> {
    const now = Math.floor(this.now() / 1000);
    return (await this.store.instances.oidcGrantsOf(accountId)).some((grant) => grant.clientId === clientId && Number(grant.exp ?? 0) > now && grant.resources === undefined);
  }

  private async exchange(ctx: KoaContextWithOIDC): Promise<void> {
    const client = ctx.oidc.client;
    if (!client) throw new errors.InvalidClient('the client could not be identified');
    const params = ctx.oidc.params as Record<string, unknown>;
    if (kindOf(client).kind === 'cli') { await this.cliExchange(ctx, client, params); return; }
    if (params.subject_token_type !== OWNER_TOKEN_TYPE) throw new errors.CustomOIDCProviderError('invalid_request', `a run token is exchanged for ${OWNER_TOKEN_TYPE}`);
    const resource = runResourceOf(client.clientId);
    if (params.resource !== resource) throw new errors.CustomOIDCProviderError('invalid_target', 'a run token is only for the instance asking for it');
    const runId = params.koala_run;
    if (typeof runId !== 'string' || !runId) throw new errors.CustomOIDCProviderError('invalid_request', 'name the run as koala_run');
    const space = params.koala_space;
    if (space !== undefined && (typeof space !== 'string' || !space)) throw new errors.CustomOIDCProviderError('invalid_request', 'name the check space as koala_space, or leave it out');
    const kind = kindOf(client);
    const accountId = String(params.subject_token ?? '');
    if (!accountId) throw new errors.CustomOIDCProviderError('invalid_request', 'name the person the run acts for as subject_token');
    const shares = await this.sharesAt(client, accountId);
    if (kind.kind !== 'instance' || (kind.owner !== accountId && shares.projects.length === 0 && shares.apps.length === 0)) throw new errors.CustomOIDCProviderError('invalid_grant', `${accountId} is on nothing of this Koala, so no run acts for them`);
    const user = await this.store.accounts.getUserById(accountId);
    if (!user || user.removal) throw new errors.CustomOIDCProviderError('invalid_grant', 'that account is not there');
    if (!(await this.liveSignIn(accountId, client.clientId))) throw new errors.CustomOIDCProviderError('invalid_grant', `${accountId} is not signed in to this Koala: they sign in again, and their runs can act for them`);

    const grant = new this.provider.Grant({ accountId, clientId: client.clientId });
    grant.addResourceScope(resource, RUN_SCOPE);
    const grantId = await grant.save();
    await this.store.instances.oidcUpsert('KoalaRun', grantId, { grantId, accountId, clientId: client.clientId, runId, ...(space ? { space } : {}), claims: claimsFor(user, kind, shares) }, SESSION_SECONDS);

    const at = new this.provider.AccessToken({ accountId, client, grantId, gty: 'token_exchange', scope: RUN_SCOPE });
    at.resourceServer = this.runServer(resource);
    const accessToken = await at.save();
    const rt = new this.provider.RefreshToken({ accountId, client, grantId, gty: 'token_exchange', resource, rotations: 0, scope: RUN_SCOPE });
    const refreshToken = await rt.save();
    ctx.body = { access_token: accessToken, issued_token_type: ACCESS_TOKEN_TYPE, token_type: 'Bearer', expires_in: at.expiration, refresh_token: refreshToken, scope: RUN_SCOPE };
  }

  private async cliExchange(ctx: KoaContextWithOIDC, client: NonNullable<KoaContextWithOIDC['oidc']['client']>, params: Record<string, unknown>): Promise<void> {
    const subjectToken = params.subject_token;
    if (params.subject_token_type !== ACCESS_TOKEN_TYPE || typeof subjectToken !== 'string' || !subjectToken) {
      throw new errors.CustomOIDCProviderError('invalid_request', `the CLI exchanges its own access token: name it as subject_token, as ${ACCESS_TOKEN_TYPE}`);
    }
    const signedIn = await this.cliSignIn(subjectToken);
    if (!signedIn) throw new errors.CustomOIDCProviderError('invalid_grant', CLI_SIGN_IN_ENDED);
    const { user, grantId } = signedIn;
    const claims = await this.cliClaimsAt(params.resource, user);
    const at = new this.provider.AccessToken({ accountId: user.id, client, grantId, gty: 'token_exchange', scope: CLI_TOKEN_SCOPE });
    at.resourceServer = this.cliServer(String(params.resource));
    this.cliTokenClaims.set(at, { [KOALA_CLAIMS]: claims, koala_email: user.email, sid: grantId, act: { sub: client.clientId } });
    const accessToken = await at.save();
    if (!(await this.cliSignIn(subjectToken))) throw new errors.CustomOIDCProviderError('invalid_grant', CLI_SIGN_IN_ENDED);
    ctx.body = { access_token: accessToken, issued_token_type: ACCESS_TOKEN_TYPE, token_type: 'Bearer', expires_in: at.expiration, scope: CLI_TOKEN_SCOPE };
  }

  private async codeFor(client: RegisteringClient & { ownerId: string }): Promise<string> {
    const code = await new this.provider.InitialAccessToken({ policies: [REGISTRATION_POLICY] }).save();
    await this.store.instances.oidcBindRegistration(code, client);
    return code;
  }

  registrationCode(instance: { id: string; ownerId: string }): Promise<string> {
    return this.codeFor({ kind: 'instance', ...instance });
  }

  machineRegistrationCode(machine: { id: string; ownerId: string }): Promise<string> {
    return this.codeFor({ kind: 'machine', ...machine });
  }

  private async device(id: string): Promise<LocalAgentDeviceMetadata | undefined> {
    return (await this.store.machines.getLocalAgentDevices()).find((candidate) => candidate.id === id);
  }

  private async saveMachineClient(id: string, signIn: SignInKey, secret: string, rotated: boolean): Promise<void> {
    const device = await this.device(id);
    const heldSecret = device?.metricsClient ? decryptValue(device.metricsClient.secret, this.settings.dataKey) : undefined;
    const metricsClient = heldSecret === secret && device?.metricsClient ? device.metricsClient : { secret: encryptValue(secret, this.settings.dataKey), since: new Date(this.now()).toISOString() };
    if (!rotated) {
      await this.store.machines.updateLocalAgentDevice(id, { set: { signIn, metricsClient }, unset: ['previousSignIn', 'previousMetricsClient'] });
      return;
    }
    const previousSignIn = device?.previousSignIn ?? (device?.signIn && device.signIn.jwk.kid !== signIn.jwk.kid ? device.signIn : undefined);
    const previousMetricsClient = device?.previousMetricsClient ?? (device?.metricsClient && heldSecret !== secret ? device.metricsClient : undefined);
    await this.store.machines.updateLocalAgentDevice(id, { set: { signIn, metricsClient, ...(previousSignIn ? { previousSignIn } : {}), ...(previousMetricsClient ? { previousMetricsClient } : {}) } });
  }

  private presentedMetricsSecret(device: LocalAgentDeviceMetadata): string | undefined {
    if (!device.metricsClient) return undefined;
    const current = decryptValue(device.metricsClient.secret, this.settings.dataKey);
    if (!device.previousMetricsClient) return current;
    const previous = decryptValue(device.previousMetricsClient.secret, this.settings.dataKey);
    return basicSecretOf(Provider.ctx?.get('authorization')) === previous ? previous : current;
  }

  private async metricsSecretUsed(ctx: KoaContextWithOIDC | undefined, clientId: string | undefined): Promise<void> {
    const metricsOf = clientId ? machineOfMetricsClient(clientId) : undefined;
    const device = metricsOf ? await this.device(metricsOf) : undefined;
    if (!device?.metricsClient || !device.previousMetricsClient) return;
    if (basicSecretOf(ctx?.get('authorization')) !== decryptValue(device.metricsClient.secret, this.settings.dataKey)) return;
    await this.store.machines.updateLocalAgentDevice(device.id, { unset: ['previousMetricsClient'] });
  }

  private async registering(ctx: KoaContextWithOIDC, properties: Record<string, unknown>): Promise<void> {
    const key = registeredKeyOf(properties);
    if (!key) throw new errors.InvalidClientMetadata('register one Ed25519 public key with its kid');
    const replacing = ctx.oidc.entities.RegistrationAccessToken;
    if (replacing) {
      await replacing.destroy();
      const device = await this.device(replacing.clientId ?? '');
      if (!device?.signIn) throw new errors.InvalidToken('root keeps no key for this machine, so there is none to replace');
      const waiting = device.previousMetricsClient && device.metricsClient ? decryptValue(device.metricsClient.secret, this.settings.dataKey) : undefined;
      Object.assign(properties, machineClientMetadata({ id: device.id, ownerId: device.ownerId, key }), metricsClientIssued(device.id, waiting));
      return;
    }
    const code = ctx.oidc.entities.InitialAccessToken?.jti;
    const taken = code ? await this.store.instances.oidcTakeRegistration(code) : undefined;
    if (!taken) throw new errors.InvalidToken('this registration code was used already, or a newer one replaced it');
    if (taken.kind === 'machine') {
      const device = await this.device(taken.id);
      if (!device) throw new errors.InvalidToken('the machine this registration code was made for is gone');
      Object.assign(properties, machineClientMetadata({ id: device.id, ownerId: device.ownerId, key }), metricsClientIssued(device.id));
      return;
    }
    const instance = (await this.store.instances.getInstances()).find((candidate) => candidate.id === taken.id);
    if (!instance) throw new errors.InvalidToken('the Koala this registration code was made for is gone');
    Object.assign(properties, {
      client_id: instance.id,
      koala_kind: 'instance',
      koala_owner: instance.ownerId,
      token_endpoint_auth_method: 'private_key_jwt',
      jwks: { keys: [{ ...key, alg: SIGNING_ALG, use: 'sig' }] },
    });
  }

  get issuer(): string {
    return this.settings.issuer;
  }

  get proxied(): boolean {
    return this.settings.proxied;
  }

  async registration(clientId: string): Promise<ClientRegistration | undefined> {
    const instance = (await this.store.instances.getInstances()).find((candidate) => candidate.id === clientId);
    return instance ? instanceClient(instance) : undefined;
  }

  private async addressedClient(clientId: string): Promise<ClientRegistration | undefined> {
    const instances = this.store.instances;
    const read = async (): Promise<ClientAt> => clientAt((await instances.getInstances()).find((candidate) => candidate.id === clientId));
    const proofMadeBefore = assertionOf(Provider.ctx) !== undefined;
    const first = await read();
    if (!first || 'client' in first) return first?.client;
    return new Promise<ClientRegistration | undefined>((resolve, reject) => {
      let settled = false;
      let watching: Watching | undefined;
      const end = (): void => {
        settled = true;
        void watching?.close().catch((err: Error) => console.warn(`[sign-in] following ${clientId} for its address could not stop: ${err.message}`));
      };
      const settle = (at: ClientAt): void => {
        if (settled || (at && 'waiting' in at)) return;
        end();
        resolve(at?.client);
      };
      watching = instances.followInstance(clientId, (written) => settle(clientAt(written)));
      watching.ready.then(read).then(settle, (err: unknown) => {
        if (settled) return;
        end();
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    }).then((client) => {
      if (client && proofMadeBefore) throw new errors.TemporarilyUnavailable(`root heard ${clientId}'s address only after this request's proof was made; ask again with a fresh one`);
      return client;
    });
  }

  private adapterFor(name: string): Adapter {
    const instances = this.store.instances;
    if (name === 'Client') {
      return {
        upsert: async (id, payload) => {
          const key = registeredKeyOf(payload as Record<string, unknown>);
          if (!key) throw new errors.InvalidClientMetadata('register one Ed25519 public key with its kid');
          const sinceFor = (held: SignInKey | undefined): string => (held?.jwk.kid === key.kid ? held.since : new Date(this.now()).toISOString());
          if ((payload as KoalaClient).koala_kind === 'machine') {
            const secret = (payload as Record<string, unknown>)[METRICS_CLIENT_FIELDS.secret];
            if (typeof secret !== 'string' || !secret) throw new errors.InvalidClientMetadata('root registers a machine only with a client for its Prometheus');
            await this.saveMachineClient(id, { jwk: key, since: sinceFor((await this.device(id))?.signIn) }, secret, rotating());
            return;
          }
          const held = (await instances.getInstances()).find((candidate) => candidate.id === id)?.signIn;
          await instances.saveSignInKey(id, { jwk: key, since: sinceFor(held) });
        },
        find: async (id) => {
          const metricsOf = machineOfMetricsClient(id);
          if (metricsOf) {
            const device = await this.device(metricsOf);
            const secret = device ? this.presentedMetricsSecret(device) : undefined;
            return device && secret ? metricsClientMetadata({ id: device.id, ownerId: device.ownerId, secret }) as AdapterPayload : undefined;
          }
          const client = await this.addressedClient(id);
          if (client) return clientMetadata(client) as AdapterPayload;
          const device = await this.device(id);
          if (device?.signIn) return machineClientMetadata({ id: device.id, ownerId: device.ownerId, key: device.signIn.jwk, previous: device.previousSignIn?.jwk }) as AdapterPayload;
          const appClient = await instances.getAppClient(id);
          if (!appClient) return undefined;
          const secret = decryptValue(appClient.secretEncrypted, this.settings.dataKey);
          if (appClient.kind === 'app-api') {
            return appApiClientMetadata({ clientId: appClient.clientId, ownerId: appClient.ownerId, instanceId: appClient.instanceId, deploymentId: appClient.deploymentId, secret, authMethod: appClient.authMethod }) as AdapterPayload;
          }
          return appSsoClientMetadata({
            clientId: appClient.clientId,
            ownerId: appClient.ownerId,
            instanceId: appClient.instanceId,
            deploymentId: appClient.deploymentId,
            appType: appClient.appType,
            projectId: appClient.projectId,
            secret,
            redirectUris: appClient.redirectUris ?? [],
            backchannelLogoutUri: appClient.backchannelLogoutUri,
            authMethod: appClient.authMethod,
            signingAlg: this.appSigningAlg(),
          }) as AdapterPayload;
        },
        findByUserCode: async () => undefined,
        findByUid: async () => undefined,
        consume: async () => undefined,
        destroy: async () => undefined,
        revokeByGrantId: async () => undefined,
      };
    }
    return {
      upsert: async (id, payload, expiresIn) => instances.oidcUpsert(name, id, payload as Record<string, unknown>, expiresIn),
      find: async (id) => instances.oidcFind(name, id) as Promise<AdapterPayload | undefined>,
      findByUserCode: async (code) => instances.oidcFindBy(name, 'userCode', code) as Promise<AdapterPayload | undefined>,
      findByUid: async (uid) => instances.oidcFindBy(name, 'uid', uid) as Promise<AdapterPayload | undefined>,
      consume: async (id) => instances.oidcConsume(name, id),
      destroy: async (id) => instances.oidcDestroy(name, id),
      revokeByGrantId: async (grantId) => instances.oidcRevokeGrant(grantId),
    };
  }

  private configuration(): Configuration {
    const hasRsa = Boolean(this.settings.appSigning);
    const signingKeys: Record<string, unknown>[] = [{ ...privateJwkOf(this.settings.signing), alg: SIGNING_ALG, use: 'sig' }];
    if (this.settings.appSigning) signingKeys.push({ ...rsaPrivateJwkOf(this.settings.appSigning), alg: RSA_SIGNING_ALG, use: 'sig' });
    for (const previous of this.settings.appSigningPrevious ?? []) {
      signingKeys.push({ ...rsaPrivateJwkOf(previous), alg: RSA_SIGNING_ALG, use: 'sig' });
    }
    return {
      adapter: (name: string) => this.adapterFor(name),
      fetch: (url, options) => this.providerFetch(url, options),
      clients: [rootWebMetadata(this.settings.web.publicUrl, this.settings.web.key) as ClientMetadata, cliMetadata() as ClientMetadata],
      findAccount: async (ctx, sub) => {
        const user = await this.store.accounts.getUserById(sub);
        if (!user || user.removal) return undefined;
        const asking = ctx.oidc.client;
        const client = asking ? kindOf(asking) : undefined;
        const display = user.email.split('@')[0] || user.email;
        return {
          accountId: sub,
          claims: async () => {
            const shares = asking ? await this.sharesAt(asking, sub) : NO_SHARES;
            return {
              sub,
              email: user.email,
              email_verified: user.emailVerified !== false,
              name: display,
              preferred_username: user.email,
              ...(client ? { [KOALA_CLAIMS]: claimsFor(user, client, shares) } : {}),
              ...roleClaimsAt(client, shares),
            };
          },
        };
      },
      claims: {
        openid: ['sub'],
        email: ['email', 'email_verified'],
        [PROFILE_SCOPE]: ['name', 'preferred_username', ...appRoleClaimNames()],
        [KOALA_SCOPE]: [KOALA_CLAIMS],
      },
      scopes: [...SIGN_IN_SCOPES, PROFILE_SCOPE, SERVICE_SCOPE, APP_SCOPE, RUN_SCOPE, MACHINE_SCOPE, METRICS_SCOPE],
      conformIdTokenClaims: false,
      clientDefaults: { grant_types: ['authorization_code'], id_token_signed_response_alg: SIGNING_ALG, response_types: ['code'], token_endpoint_auth_method: 'private_key_jwt' },
      clientAuthMethods: ['private_key_jwt', 'client_secret_basic', 'client_secret_post', 'none'],
      extraClientMetadata: { properties: ['koala_kind', 'koala_owner', 'koala_instance', 'koala_deployment', 'koala_app_type', 'koala_project', METRICS_CLIENT_FIELDS.id, METRICS_CLIENT_FIELDS.secret] },
      responseTypes: ['code'],
      pkce: { required: (_ctx, client) => !isBuiltInPkceExempt(kindOf(client).appType) },
      jwks: { keys: signingKeys as never },
      enabledJWA: {
        idTokenSigningAlgValues: hasRsa ? [SIGNING_ALG, RSA_SIGNING_ALG] : [SIGNING_ALG],
        clientAuthSigningAlgValues: [SIGNING_ALG],
        userinfoSigningAlgValues: hasRsa ? [SIGNING_ALG, RSA_SIGNING_ALG] : [SIGNING_ALG],
      } as never,
      cookies: { keys: [this.settings.cookieKey], long: { httpOnly: true, sameSite: 'lax' }, short: { httpOnly: true, sameSite: 'lax' } },
      features: {
        devInteractions: { enabled: false },
        deviceFlow: {
          enabled: true,
          userCodeInputSource: async (ctx, form, _out, problem) => {
            const { status, html } = deviceCodePage(form, problem);
            ctx.type = 'html';
            if (status) ctx.status = status;
            ctx.body = html;
          },
          userCodeConfirmSource: async (ctx, form, client, deviceInfo, code) => {
            ctx.type = 'html';
            ctx.body = deviceConfirmPage(form, { asking: client.clientName!, code, from: typeof deviceInfo.ip === 'string' && deviceInfo.ip ? deviceInfo.ip : undefined });
          },
          successSource: async (ctx) => {
            ctx.type = 'html';
            ctx.body = deviceDonePage(ctx.oidc.client!.clientName!);
          },
        },
        claimsParameter: { enabled: true },
        clientCredentials: { enabled: true },
        revocation: { enabled: true },
        backchannelLogout: { enabled: true },
        rpInitiatedLogout: {
          enabled: true,
          logoutSource: async (ctx, form) => {
            const returns = ctx.oidc.client?.postLogoutRedirectUris ?? [];
            for (const header of ['Content-Security-Policy', 'Content-Security-Policy-Report-Only']) {
              const policy = ctx.response.get(header);
              if (policy) ctx.set(header, formActionAlso(policy, returns));
            }
            ctx.type = 'html';
            ctx.body = logoutPage(form);
          },
          postLogoutSuccessSource: async (ctx) => {
            ctx.type = 'html';
            ctx.body = '<!doctype html><meta charset="utf-8"><title>Signed out of Koala</title><body style="font-family:system-ui;padding:2rem"><p>This browser is signed out of Koala.</p></body>';
          },
        },
        resourceIndicators: {
          enabled: true,
          defaultResource: async () => undefined,
          useGrantedResource: async () => true,
          getResourceServerInfo: async (_ctx, indicator, client) => this.resourceServerInfo(indicator, client),
        },
        registration: {
          enabled: true,
          initialAccessToken: true,
          issueRegistrationAccessToken: false,
          policies: { [REGISTRATION_POLICY]: async (ctx, properties) => this.registering(ctx, properties as Record<string, unknown>) },
        },
        registrationManagement: { enabled: true, rotateRegistrationAccessToken: false },
        userinfo: { enabled: true },
        pushedAuthorizationRequests: { enabled: false },
      },
      interactions: { url: (_ctx, interaction) => `${INTERACTION_PATH}/${interaction.uid}` },
      issueRefreshToken: async (_ctx, client) => client.grantTypeAllowed('refresh_token'),
      expiresWithSession: async () => false,
      extraTokenClaims: async (ctx, token) => {
        if (token.kind === 'ClientCredentials') {
          await this.metricsSecretUsed(ctx, token.clientId);
          const appClaims = await this.appApiClaims(ctx, token.clientId);
          if (appClaims) return appClaims;
          return this.machineKeyClaim(ctx, token.clientId);
        }
        if (token.kind !== 'AccessToken' || !token.grantId) return undefined;
        const run = await this.store.instances.oidcFind('KoalaRun', token.grantId);
        if (run) return { koala_run: run.runId, ...(run.space ? { koala_space: run.space } : {}), [KOALA_CLAIMS]: run.claims, act: { sub: run.clientId } };
        return this.cliTokenClaims.get(token);
      },
      rotateRefreshToken: async (ctx) => {
        const grantId = ctx.oidc.entities.Grant?.jti;
        if (!grantId) throw new Error('root renews a sign-in only under its grant, and this renewal named none');
        await this.used(grantId);
        return true;
      },
      loadExistingGrant: async (ctx: KoaContextWithOIDC) => {
        const accountId = ctx.oidc.session?.accountId;
        const client = ctx.oidc.client;
        if (!accountId || !client) return undefined;
        const kind = kindOf(client);
        if (signInRefusal(kind, accountId, await this.sharesAt(client, accountId))) return undefined;
        const confirmed = ctx.oidc.result?.consent?.grantId;
        if (kind.kind === 'cli' && !confirmed) return undefined;
        const existing = confirmed || ctx.oidc.session?.grantIdFor(client.clientId);
        const grant = (existing ? await this.provider.Grant.find(existing) : undefined) ?? new this.provider.Grant({ clientId: client.clientId, accountId });
        grantsSignIn(grant, kind);
        await this.used(await grant.save());
        return grant;
      },
      ttl: {
        AccessToken: (_ctx, token) => token.resourceServer?.accessTokenTTL ?? CLAIMS_SECONDS,
        AuthorizationCode: 60,
        ClientCredentials: (_ctx, token) => token.resourceServer?.accessTokenTTL ?? SERVICE_TOKEN_SECONDS,
        DeviceCode: DEVICE_CODE_SECONDS,
        IdToken: CLAIMS_SECONDS,
        Interaction: 60 * 60,
        RegistrationAccessToken: SERVICE_TOKEN_SECONDS,
        RefreshToken: SESSION_SECONDS,
        Session: SESSION_SECONDS,
        Grant: SESSION_SECONDS,
      },
      renderError: async (ctx, out) => {
        ctx.type = 'text/plain; charset=utf-8';
        ctx.body = `Koala could not sign you in: ${out.error_description ?? out.error}`;
      },
    };
  }

  private async asksThePerson(details: InteractionDetails): Promise<boolean> {
    const client = await this.provider.Client.find(String(details.params.client_id ?? ''));
    return details.prompt.name === 'consent' && !details.deviceCode && kindOf(client).kind === 'cli';
  }

  async programAsking(req: IncomingMessage, res: ServerResponse): Promise<{ page: string; returns: string } | undefined> {
    const details = await this.provider.interactionDetails(req, res);
    const user = details.session?.accountId && await this.asksThePerson(details) ? await this.store.accounts.getUserById(details.session.accountId) : undefined;
    if (!user) return undefined;
    return { page: programApprovalPage({ asking: CLI_NAME, email: user.email, action: `${INTERACTION_PATH}/${details.uid}/approval` }), returns: String(details.params.redirect_uri) };
  }

  async answerProgram(req: IncomingMessage, res: ServerResponse, allowed: boolean): Promise<'answered' | 'gone'> {
    if (!(await this.pendingInteraction(req, res))) return 'gone';
    const details = await this.provider.interactionDetails(req, res);
    const accountId = details.session?.accountId;
    if (!accountId || !(await this.asksThePerson(details))) return 'gone';
    const { result, merge } = allowed
      ? await this.resultFor(details, accountId, undefined, true)
      : { result: { error: 'access_denied', error_description: REFUSED_AT_ROOT }, merge: false };
    await this.provider.interactionFinished(req, res, result, { mergeWithLastSubmission: merge });
    return 'answered';
  }

  private async resultFor(details: InteractionDetails, accountId: string, signedInAt?: number | undefined, allowed = false): Promise<{ result: InteractionResults; merge: boolean }> {
    const client = await this.provider.Client.find(String(details.params.client_id ?? ''));
    const refusal = client ? signInRefusal(kindOf(client), accountId, await this.sharesAt(client, accountId)) : 'root does not know what is asking you to sign in';
    if (refusal) return { result: { error: 'access_denied', error_description: refusal }, merge: false };
    if (details.prompt.name === 'login' || (await this.asksThePerson(details) && !allowed)) return { result: { login: { accountId, ...(signedInAt === undefined ? {} : { ts: signedInAt }) } }, merge: false };
    const kind = kindOf(client!);
    const held = kind.kind === 'cli' ? undefined : details.grantId;
    const grant = (held ? await this.provider.Grant.find(held) : undefined) ?? new this.provider.Grant({ clientId: client!.clientId, accountId });
    grantsSignIn(grant, kind);
    return { result: { consent: { grantId: await grant.save() } }, merge: true };
  }

  private async signedInTo(client: KoalaClient): Promise<SignedInKoala | undefined> {
    const kind = kindOf(client);
    if (!kind.owner) return undefined;
    if (kind.kind === 'instance') return { instanceId: client.clientId, ownerId: kind.owner };
    if (kind.kind !== 'app-sso' || !kind.instanceId) return undefined;
    const app = (await this.store.instances.getAppClient(client.clientId))?.name;
    return { instanceId: kind.instanceId, ownerId: kind.owner, ...(app ? { app } : {}) };
  }

  private async codeIssued(ctx: KoaContextWithOIDC): Promise<void> {
    if (!ctx.oidc || !['authorization', 'resume', 'device_resume'].includes(ctx.oidc.route)) return;
    const { AuthorizationCode, DeviceCode } = ctx.oidc.entities;
    const code = AuthorizationCode ?? DeviceCode;
    const client = ctx.oidc.client;
    if (!code?.accountId || !client) return;
    const { accountId } = code;
    if (kindOf(client).kind !== 'cli') {
      await this.settings.signIns.signedIn(ctx.req as Asked, ctx.res as Answer, { accountId, koala: await this.signedInTo(client) });
      return;
    }
    if (!code.grantId) throw new Error('root let the CLI in under no grant, so nobody could end that sign-in');
    const askedFrom = DeviceCode?.deviceInfo?.ip;
    const cli = { signIn: code.grantId, ...(DeviceCode ? { code: typeof askedFrom === 'string' && askedFrom ? { askedFrom } : {} } : {}) };
    try {
      await this.settings.signIns.signedIn(ctx.req as Asked, ctx.res as Answer, { accountId, cli });
    } catch (err) {
      await this.forgetGrant(code.grantId);
      throw err;
    }
  }

  private cliGrantGone(ctx: KoaContextWithOIDC, grantId: string): void {
    const { RefreshToken, AccessToken, DeviceCode, AuthorizationCode } = ctx.oidc.entities;
    const held = [RefreshToken, AccessToken, DeviceCode, AuthorizationCode].find((token) => token?.grantId === grantId);
    if (held?.accountId && held.clientId === CLI_CLIENT) this.settings.signIns.changed(held.accountId);
  }

  async cliSignInsOf(personId: string): Promise<ReadonlySet<string>> {
    const now = Math.floor(this.now() / 1000);
    const live = (await this.store.instances.oidcGrantsOf(personId)).filter((grant) => grant.clientId === CLI_CLIENT && Number(grant.exp ?? 0) > now);
    return new Set(live.flatMap((grant) => (typeof grant.jti === 'string' ? [grant.jti] : [])));
  }

  async endCliSignIn(personId: string, signIn: string): Promise<void> {
    if (!(await this.cliSignInsOf(personId)).has(signIn)) return;
    const at = new Date(this.now()).toISOString();
    for (const instanceId of await this.koalasOf(personId)) await this.queueLogout(instanceId, personId, at, { signIn });
    await this.forgetGrant(signIn);
    this.settings.signIns.changed(personId);
    void this.deliverAndSchedule();
  }

  async continueInteraction(req: IncomingMessage, res: ServerResponse, signedIn: { accountId: string; sessionAt: number } | undefined): Promise<{ resume: string; again: boolean } | undefined> {
    const details = await this.provider.interactionDetails(req, res);
    const resume = `${INTERACTION_PATH}/${details.uid}`;
    const provedAlready = details.prompt.name === 'consent' ? details.session?.accountId : undefined;
    if (provedAlready) {
      const { result, merge } = await this.resultFor(details, provedAlready);
      await this.provider.interactionFinished(req, res, result, { mergeWithLastSubmission: merge });
      return undefined;
    }
    if (!signedIn) return { resume, again: false };
    const maxAge = details.params.max_age;
    if (!webSessionVouches(maxAge === undefined ? undefined : Number(maxAge), signedIn.sessionAt, this.now())) return { resume, again: true };
    const { result, merge } = await this.resultFor(details, signedIn.accountId, Math.floor(signedIn.sessionAt / 1000));
    await this.provider.interactionFinished(req, res, result, { mergeWithLastSubmission: merge });
    return undefined;
  }

  async pendingInteraction(req: IncomingMessage, res: ServerResponse): Promise<PendingInteraction | undefined> {
    try {
      const details = await this.provider.interactionDetails(req, res);
      const held = (details.result as { koala?: unknown } | undefined)?.koala;
      return { uid: details.uid, held: held && typeof held === 'object' ? held as InteractionHeld : {} };
    } catch (err) {
      if (err instanceof errors.SessionNotFound) return undefined;
      throw err;
    }
  }

  async holdInInteraction(req: IncomingMessage, res: ServerResponse, held: InteractionHeld): Promise<void> {
    const details = await this.provider.interactionDetails(req, res);
    details.result = { koala: held };
    await details.persist();
  }

  async finishInteraction(req: IncomingMessage, res: ServerResponse, accountId: string): Promise<string> {
    const details = await this.provider.interactionDetails(req, res);
    const { result, merge } = await this.resultFor(details, accountId);
    return this.provider.interactionResult(req, res, result, { mergeWithLastSubmission: merge });
  }

  async serviceCaller(token: string): Promise<ServiceCaller | undefined> {
    const found = await this.provider.ClientCredentials.find(token);
    if (!found?.clientId || found.exp === undefined || found.isExpired || !found.scopes.has(SERVICE_SCOPE)) return undefined;
    const client = await this.provider.Client.find(found.clientId);
    if (!client || kindOf(client).kind !== 'instance') return undefined;
    return { clientId: client.clientId, kind: 'instance', until: found.exp * 1000 };
  }

  private async appApiClaims(ctx: KoaContextWithOIDC | undefined, clientId: string | undefined): Promise<Record<string, unknown> | undefined> {
    const authenticated = ctx?.oidc?.client;
    const client = authenticated?.clientId === clientId ? authenticated : clientId ? await this.provider.Client.find(clientId) : undefined;
    if (!client) return undefined;
    const kind = kindOf(client);
    if (kind.kind !== 'app-api' || !kind.owner || !kind.instanceId || !kind.deploymentId) return undefined;
    const user = await this.store.accounts.getUserById(kind.owner);
    if (!user || user.removal) throw new errors.InvalidGrant('the owner of this app API client is gone');
    return {
      koala_owner: user.id,
      koala_email: user.email,
      koala_name: user.email.split('@')[0] || user.email,
      koala_instance: kind.instanceId,
      koala_deployment: kind.deploymentId,
      [KOALA_CLAIMS]: claimsFor(user, { kind: 'instance', owner: user.id }),
    };
  }

  private viewOfAppClient(client: AppOAuthClient): AppOAuthClientView {
    return {
      clientId: client.clientId,
      deploymentId: client.deploymentId,
      kind: client.kind,
      name: client.name,
      ...(client.appType ? { appType: client.appType } : {}),
      ...(client.redirectUris ? { redirectUris: client.redirectUris } : {}),
      ...(client.kind === 'app-api' ? { resource: appResourceOf(client.instanceId, client.deploymentId) } : {}),
      createdAt: client.createdAt,
    };
  }

  async createAppClient(input: {
    instanceId: string;
    ownerId: string;
    deploymentId: string;
    kind: 'app-api' | 'app-sso';
    name: string;
    appType?: string | undefined;
    redirectUris?: string[] | undefined;
    authMethod?: 'client_secret_basic' | 'client_secret_post' | undefined;
    projectId?: string | undefined;
    backchannelLogoutUri?: string | undefined;
  }): Promise<AppOAuthClientView & { clientSecret: string; issuer: string; tokenEndpoint: string }> {
    const prefix = input.kind === 'app-api' ? 'app-api' : 'app-sso';
    const clientId = `${prefix}-${crypto.randomBytes(12).toString('hex')}`;
    const clientSecret = crypto.randomBytes(32).toString('base64url');
    const stored: AppOAuthClient = {
      clientId,
      instanceId: input.instanceId,
      deploymentId: input.deploymentId,
      ownerId: input.ownerId,
      kind: input.kind,
      name: input.name.trim() || clientId,
      ...(input.appType ? { appType: input.appType } : {}),
      secretEncrypted: encryptValue(clientSecret, this.settings.dataKey),
      ...(input.authMethod ? { authMethod: input.authMethod } : {}),
      ...(input.redirectUris ? { redirectUris: input.redirectUris } : {}),
      ...(input.kind === 'app-sso' && input.projectId ? { projectId: input.projectId } : {}),
      ...(input.kind === 'app-sso' && input.backchannelLogoutUri ? { backchannelLogoutUri: input.backchannelLogoutUri } : {}),
      createdAt: new Date(this.now()).toISOString(),
    };
    await this.store.instances.saveAppClient(stored);
    return {
      ...this.viewOfAppClient(stored),
      clientSecret,
      issuer: this.settings.issuer,
      tokenEndpoint: `${this.settings.issuer}/token`,
    };
  }

  async updateAppSignInClient(instanceId: string, clientId: string, update: AppSignInClientUpdate): Promise<AppOAuthClientView | undefined> {
    const found = await this.store.instances.getAppClient(clientId);
    if (!found || found.instanceId !== instanceId || found.kind !== 'app-sso') return undefined;
    await this.store.instances.updateAppSignInClient(clientId, update);
    return this.viewOfAppClient({ ...found, redirectUris: update.redirectUris });
  }

  async getAppClientForInstance(instanceId: string, clientId: string): Promise<AppOAuthClientView | undefined> {
    const found = await this.store.instances.getAppClient(clientId);
    if (!found || found.instanceId !== instanceId) return undefined;
    return this.viewOfAppClient(found);
  }

  async listAppClients(instanceId: string, deploymentId?: string): Promise<AppOAuthClientView[]> {
    return (await this.store.instances.getAppClients(instanceId, deploymentId)).map((client) => this.viewOfAppClient(client));
  }

  async revokeAppClient(instanceId: string, clientId: string): Promise<boolean> {
    const found = await this.store.instances.getAppClient(clientId);
    if (!found || found.instanceId !== instanceId) return false;
    const deleted = await this.store.instances.deleteAppClient(clientId);
    await this.dropLogoutsTo([clientId]);
    return deleted;
  }

  async revokeDeploymentAppClients(instanceId: string, deploymentId: string): Promise<number> {
    const clientIds = (await this.store.instances.getAppClients(instanceId, deploymentId)).map((client) => client.clientId);
    const deleted = await this.store.instances.deleteDeploymentAppClients(instanceId, deploymentId);
    await this.dropLogoutsTo(clientIds);
    return deleted;
  }

  private async dropLogoutsTo(clientIds: readonly string[]): Promise<void> {
    const gone = new Set(clientIds);
    for (const delivery of await this.store.instances.pendingLogouts()) {
      if (gone.has(delivery.clientId)) await this.store.instances.logoutDelivered(delivery.id);
    }
  }

  private async forgetGrants(personId: string, clientIds: readonly string[]): Promise<void> {
    const of = new Set(clientIds);
    const grantIds = (await this.store.instances.oidcGrantsOf(personId))
      .filter((grant) => typeof grant.clientId === 'string' && of.has(grant.clientId) && typeof grant.jti === 'string')
      .map((grant) => grant.jti as string);
    for (const grantId of grantIds) await this.forgetGrant(grantId);
  }

  private async forgetGrant(grantId: string): Promise<void> {
    await Promise.all([this.provider.AccessToken, this.provider.RefreshToken, this.provider.AuthorizationCode, this.provider.DeviceCode].map((model) => model.revokeByGrantId(grantId)));
    await (await this.provider.Grant.find(grantId))?.destroy();
  }

  private async machineKeyClaim(ctx: KoaContextWithOIDC | undefined, clientId: string | undefined): Promise<{ [MACHINE_KEY_CLAIM]: string } | undefined> {
    const authenticated = ctx?.oidc?.client;
    const client = authenticated?.clientId === clientId ? authenticated : clientId ? await this.provider.Client.find(clientId) : undefined;
    if (!client || kindOf(client).kind !== 'machine') return undefined;
    const device = await this.device(client.clientId);
    if (!device?.signIn) return undefined;
    const kid = authenticated?.clientId === client.clientId ? assertionKid(ctx) : device.signIn.jwk.kid;
    if (kid === device.signIn.jwk.kid && device.previousSignIn) await this.store.machines.updateLocalAgentDevice(device.id, { unset: ['previousSignIn'] });
    await this.settings.machineTokens.issued(device).catch((err: Error) => console.warn(`[machines] ${device.name} is given its token, but its mesh address could not be checked: ${err.message}`));
    return kid ? { [MACHINE_KEY_CLAIM]: kid } : undefined;
  }

  async machineOfKey(token: string): Promise<MachineCaller | undefined> {
    const found = await this.provider.ClientCredentials.find(token);
    if (!found?.clientId || found.exp === undefined || found.isExpired || !found.scopes.has(MACHINE_SCOPE)) return undefined;
    const client = await this.provider.Client.find(found.clientId);
    if (!client) return undefined;
    const kind = kindOf(client);
    if (kind.kind !== 'machine' || !kind.owner) return undefined;
    const tokenKey = (found.extra as Record<string, unknown> | undefined)?.[MACHINE_KEY_CLAIM];
    const device = await this.device(client.clientId);
    const since = [device?.signIn, device?.previousSignIn].find((held) => held && tokenKey === held.jwk.kid)?.since;
    if (!tokenKey || !since) return undefined;
    return { deviceId: client.clientId, ownerId: kind.owner, until: found.exp * 1000, keyEnds: machineKeyEnds(since) };
  }

  async machineCaller(token: string): Promise<MachineCaller | undefined> {
    const caller = await this.machineOfKey(token);
    return caller && caller.keyEnds > this.now() ? caller : undefined;
  }

  async keyReplacement(deviceId: string): Promise<KeyReplacement> {
    const client = await this.provider.Client.find(deviceId);
    if (!client || kindOf(client).kind !== 'machine') throw new Error(`root keeps no key for the machine ${deviceId}, so there is none to replace`);
    const registrationAccessToken = await Object.assign(new this.provider.RegistrationAccessToken(), { clientId: deviceId, policies: [REGISTRATION_POLICY] }).save();
    return { registrationAccessToken, registrationClientUri: `${this.settings.issuer}/reg/${encodeURIComponent(deviceId)}` };
  }

  async revoke(event: AccessRevoked): Promise<void> {
    await this.store.instances.deleteOwnerApiClients(event.personId);
    const clientIds = await this.store.instances.oidcForgetAccount(event.personId, event.kept?.rootSid);
    const everJoined = event.because === 'account-removed' ? await this.koalasEverJoined(event.personId) : [];
    for (const clientId of new Set([...clientIds, ...await this.koalasOf(event.personId), ...everJoined])) await this.enqueueLogout(clientId, event.personId, event.at, event.because);
    this.settings.signIns.changed(event.personId);
    void this.deliverAndSchedule();
  }

  private async koalasOf(personId: string): Promise<Set<string>> {
    const own = (await this.store.instances.getInstances(personId)).filter((instance) => instance.signIn).map((instance) => instance.id);
    const joined = (await this.store.accounts.shares({ personId })).map((share) => share.instanceId);
    return new Set([...own, ...joined]);
  }

  private async koalasEverJoined(personId: string): Promise<string[]> {
    const used = (await this.store.accounts.getInvites()).filter((invite) => invite.usedBy === personId);
    return used.flatMap((invite) => sharedInviteOf(invite)?.instanceId ?? []);
  }

  async removedFrom(share: Share, at: string): Promise<void> {
    const held = await this.store.accounts.shares({ personId: share.personId });
    const left = !held.some((one) => one.instanceId === share.instanceId);
    const why = share.to.kind === 'project' ? 'removed-from-project' : 'removed-from-app';
    const apps = await this.appClientsOf(share, held);
    await this.forgetGrants(share.personId, apps.map((client) => client.clientId));
    await this.enqueueLogout(share.instanceId, share.personId, at, why, share.to, left);
    for (const client of apps.filter(hearsLogout)) await this.enqueueLogout(client.clientId, share.personId, at, why, share.to);
    void this.deliverAndSchedule();
  }

  async narrowed(share: Share, at: string): Promise<void> {
    if (share.to.kind === 'project') {
      await this.enqueueLogout(share.instanceId, share.personId, at, 'role-narrowed', share.to);
    } else {
      const apps = await this.appClientsOf(share, []);
      await this.forgetGrants(share.personId, apps.map((client) => client.clientId));
      await this.enqueueLogout(share.instanceId, share.personId, at, 'app-role-lowered', share.to);
      for (const client of apps.filter(hearsLogout)) await this.enqueueLogout(client.clientId, share.personId, at, 'app-role-lowered', share.to);
    }
    void this.deliverAndSchedule();
  }

  private async appClientsOf(share: Share, stillHeld: readonly Share[]): Promise<AppOAuthClient[]> {
    const ownApps = new Set(stillHeld.filter((held) => held.instanceId === share.instanceId && held.to.kind === 'app').map((held) => held.to.id));
    return (await this.store.instances.getAppClients(share.instanceId))
      .filter((client) => client.kind === 'app-sso')
      .filter((client) => (share.to.kind === 'app' ? client.deploymentId === share.to.id : client.projectId === share.to.id && !ownApps.has(client.deploymentId)));
  }

  async appLogoutsWaiting(instanceId: string): Promise<AppLogoutWaiting[]> {
    const clients = new Map((await this.store.instances.getAppClients(instanceId)).map((client) => [client.clientId, client]));
    const waiting = (await this.store.instances.pendingLogouts()).flatMap((delivery) => (delivery.why && clients.has(delivery.clientId) && (delivery.attempts ?? 0) > 0 ? [delivery] : []));
    return Promise.all(waiting.map(async (delivery) => {
      const app = clients.get(delivery.clientId)!;
      const email = (await this.store.accounts.getUserById(delivery.subject))?.email;
      return {
        app: app.deploymentId,
        name: app.name,
        ...(email ? { email } : {}),
        why: delivery.why,
        since: delivery.revokedAt,
        attempts: delivery.attempts ?? 0,
        lastError: delivery.lastError ?? '',
        lastTriedAt: delivery.lastTriedAt ?? '',
      };
    }));
  }

  private appSigningAlg(): typeof RSA_SIGNING_ALG | typeof SIGNING_ALG {
    return this.settings.appSigning ? RSA_SIGNING_ALG : SIGNING_ALG;
  }

  async appsOn(instanceId: string): Promise<AppOnKoala[]> {
    return appsOnKoala(await this.store.instances.getAppClients(instanceId), appRoleChoiceOf);
  }

  private async logoutAddress(clientId: string): Promise<string | undefined> {
    const instance = await this.registration(clientId);
    if (instance) return String(clientMetadata(instance).backchannel_logout_uri);
    return (await this.store.instances.getAppClient(clientId))?.backchannelLogoutUri;
  }

  private async queueLogout(clientId: string, subject: string, revokedAt: string, ended: AccessEnded | OneSignInEnded): Promise<void> {
    const url = await this.logoutAddress(clientId);
    if (url) await this.store.instances.enqueueLogout({ id: crypto.randomUUID(), clientId, url, subject, revokedAt, ...ended });
  }

  private async enqueueLogout(clientId: string, subject: string, revokedAt: string, why: AccessRevoked['because'], on?: SharedThing, left = false): Promise<void> {
    await this.queueLogout(clientId, subject, revokedAt, {
      why,
      ...(on?.kind === 'project' ? { projectId: on.id } : {}),
      ...(on?.kind === 'app' ? { appId: on.id } : {}),
      ...(left ? { left: true as const } : {}),
    });
  }

  keepDelivering(again: Reopening = reopening()): void {
    this.again = again;
    void this.deliverAndSchedule();
  }

  stopDelivering(): void {
    clearTimeout(this.nextDelivery);
    this.again = undefined;
  }

  private async deliverAndSchedule(): Promise<void> {
    await this.deliverLogouts();
    const again = this.again;
    if (!again) return;
    clearTimeout(this.nextDelivery);
    if (!(await this.store.instances.pendingLogouts()).length) {
      again.reset();
      return;
    }
    this.nextDelivery = again.later(() => { void this.deliverAndSchedule(); });
    this.nextDelivery.unref?.();
  }

  async logoutToken(delivery: LogoutDelivery): Promise<string> {
    const claims = logoutClaims(this.settings.issuer, delivery.clientId, { ...delivery, at: delivery.revokedAt }, Math.floor(this.now() / 1000));
    const toApp = (await this.store.instances.getAppClient(delivery.clientId)) !== undefined;
    const key = toApp ? this.settings.appSigning ?? this.settings.signing : this.settings.signing;
    return new SignJWT({ ...claims })
      .setProtectedHeader({ alg: toApp ? this.appSigningAlg() : SIGNING_ALG, typ: LOGOUT_TYP, kid: key.kid })
      .sign(key.privateKey);
  }

  deliverLogouts(): Promise<void> {
    this.delivering ??= this.deliverPending().finally(() => { this.delivering = undefined; });
    return this.delivering;
  }

  private async providerFetch(url: string | URL | Request, options: (RequestInit & { dispatcher?: unknown }) | undefined): Promise<Response> {
    const { signal: _deadline, dispatcher: _guard, ...init } = options ?? {};
    const origin = new URL(url instanceof Request ? url.url : url).origin;
    const instance = (await this.store.instances.getInstances()).find((candidate) => URL.canParse(candidate.url ?? '') && new URL(candidate.url!).origin === origin);
    return this.settings.reach.fetchFor(instance ?? {})(url, init);
  }

  private async deliveryFetch(delivery: LogoutDelivery): Promise<typeof fetch> {
    const instanceId = (await this.store.instances.getAppClient(delivery.clientId))?.instanceId ?? delivery.clientId;
    const instance = (await this.store.instances.getInstances()).find((candidate) => candidate.id === instanceId);
    return this.settings.reach.fetchFor(instance ?? {});
  }

  private async deliverPending(): Promise<void> {
    for (const delivery of await this.store.instances.pendingLogouts()) {
      try {
        const sent = await (await this.deliveryFetch(delivery))(delivery.url, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ logout_token: await this.logoutToken(delivery) }).toString(),
        });
        if (sent.ok) await this.store.instances.logoutDelivered(delivery.id);
        else await this.store.instances.logoutFailed(delivery.id, `answered ${sent.status}`, new Date(this.now()).toISOString());
      } catch (err) {
        await this.store.instances.logoutFailed(delivery.id, failureOf(err), new Date(this.now()).toISOString());
      }
    }
  }
}

function failureOf(err: unknown): string {
  const failure = err as Error & { cause?: { code?: string; message?: string } };
  const cause = failure.cause?.code ?? failure.cause?.message;
  return cause ? `${failure.message}: ${cause}` : failure.message;
}
