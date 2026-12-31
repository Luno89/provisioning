import * as client from 'openid-client';
import { jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import {
  decryptValue, encryptValue, refusedByServer, revocationShaped, sessionsRevokedBy, type Reopening,
  type AccessRevocations, type AccessRevoked, type BrowserPerson, type BrowserSessions, type Claim, type Database, type DependencyId, type Freshened, type PersonThroughRoot, type SecretKey, type SignInStarted, type UserMetadata,
} from '../../platform/index.js';
import type { IdentityKeyPair } from '../lib/identity-token.js';
import type { RunToken, RunTokenRoot } from '../../engine/index.js';
import {
  ACCESS_JWT_TYP, admittedTo, APP_SCOPE, holdsOnlyApps, appResourceOf, claimsShaped, confirmationProblem, CONFIRMING_MAX_AGE, CLI_TOKEN_SCOPE, INSTANCE_OF_ANOTHER, KOALA_CLAIMS, LOGOUT_EVENT, LOGOUT_TYP, OWNER_TOKEN_TYPE, ROOT_WEB_ID_TOKEN_CLAIMS, runResourceOf, safeNextPath, TOKEN_EXCHANGE,
  SIGN_IN_SCOPES, SIGNING_ALG, type ClientKind,
} from '../lib/oidc.js';
import { EdgeRevocations } from './EdgeRevocations.js';
import { RootClient } from './RootClient.js';
import { checkMachineAccess, checkMetricsAccess, rootKeySet, type MachineAccess } from '../lib/machine-access.js';

type Store = Pick<Database, 'instances' | 'accounts' | 'platform'>;

export interface RootSignInSettings {
  kind: ClientKind;
  clientId: string;
  rootUrl: string;
  publicUrl: string;
  owner?: string | undefined;
  clientKeys: IdentityKeyPair;
  registrationCode: string;
  dataKey: SecretKey;
  reach?: typeof fetch | undefined;
}

export interface RootSignInDeps {
  store: Store;
  sessions: Pick<BrowserSessions, 'endOf'>;
  revocations: AccessRevocations;
  dependency: { failed(dependency: DependencyId, err: unknown): unknown };
}

export interface Started {
  url: string;
  started: SignInStarted;
}

export type SignedIn =
  | { ok: true; person: BrowserPerson; next?: string | undefined; confirming?: true | undefined; onlyApps?: true | undefined }
  | { ok: false; status: 400 | 401 | 403; error: string; notOnThisKoala?: true | undefined };


export interface CheckedRunToken {
  personId: string;
  runId: string;
  claims: Claim[];
  space?: string | undefined;
}

export interface CheckedCliToken {
  personId: string;
  email: string;
  claims: Claim[];
  signIn: string;
  issuedAtMs: number;
}


const causesOf = (err: unknown): string[] => {
  const said: string[] = [];
  for (let cause = (err as { cause?: unknown }).cause; cause instanceof Error; cause = cause.cause) said.push(cause.message);
  return said;
};

const refusedHere = (error: string): SignedIn => {
  if (error === INSTANCE_OF_ANOTHER) return { ok: false, status: 403, error, notOnThisKoala: true };
  return { ok: false, status: error.includes('someone else') ? 403 : 401, error };
};

const reasonOf = (err: unknown): string => {
  const known = err as { error?: unknown; error_description?: unknown; message?: unknown };
  if (typeof known.error_description === 'string' && known.error_description) return known.error_description;
  if (typeof known.error === 'string' && known.error) return known.error;
  return [String(known.message ?? err), ...causesOf(err)].join(': ');
};

type GrantedTokens = Awaited<ReturnType<typeof client.authorizationCodeGrant>>;

export interface CheckedAppToken {
  clientId: string;
  ownerId: string;
  email: string;
  name: string;
  deploymentId: string;
  claims: readonly Claim[];
  issuedAtMs: number;
}

export class RootSignIn implements RunTokenRoot, PersonThroughRoot {
  private keys: Promise<JWTVerifyGetKey> | undefined;
  private readonly refreshing = new Map<string, Promise<Freshened>>();
  private readonly store: Store;
  private readonly revocations: AccessRevocations;
  readonly client: RootClient;

  constructor(
    private readonly settings: RootSignInSettings,
    private readonly deps: RootSignInDeps,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.store = deps.store;
    this.revocations = deps.revocations;
    const { kind, clientId, rootUrl, publicUrl, owner, clientKeys, registrationCode, reach } = settings;
    this.client = new RootClient({ kind, clientId, rootUrl, publicUrl, owner, keys: clientKeys, registrationCode, reach }, now);
  }

  get issuer(): string {
    return this.client.issuer;
  }

  get redirectUri(): string {
    return `${this.settings.publicUrl.replace(/\/+$/, '')}/api/auth/oidc/callback`;
  }

  get registered(): Promise<void> {
    return this.client.registered;
  }

  private config(): Promise<client.Configuration> {
    return this.client.config();
  }

  async register(): Promise<void> {
    await this.client.register();
  }

  keepRegistering(log: (message: string) => void, again?: Reopening): void {
    this.client.keepRegistering(log, again);
  }

  async start(next: unknown, confirming = false): Promise<Started> {
    const verifier = client.randomPKCECodeVerifier();
    const state = client.randomState();
    const nonce = client.randomNonce();
    const url = client.buildAuthorizationUrl(await this.config(), {
      redirect_uri: this.redirectUri,
      scope: SIGN_IN_SCOPES.filter((scope) => scope !== 'offline_access').join(' '),
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      state,
      nonce,
      ...(this.settings.kind === 'root-web' ? { claims: ROOT_WEB_ID_TOKEN_CLAIMS } : { prompt: 'login' }),
      ...(confirming ? { prompt: 'login', max_age: String(CONFIRMING_MAX_AGE) } : {}),
    });
    const going = safeNextPath(next);
    return { url: url.href, started: { verifier, state, nonce, ...(going ? { next: going } : {}), ...(confirming ? { confirming: this.now() } : {}) } };
  }

  private personOf(tokens: GrantedTokens, sessionAt: number, kept?: BrowserPerson): BrowserPerson | string {
    const payload = tokens.claims();
    if (!payload) return 'root sent no identity';
    const begunAt = kept ? kept.begunAt : payload.iat * 1000;
    const claims = payload[KOALA_CLAIMS];
    if (typeof payload.sub !== 'string' || typeof payload.email !== 'string' || !claimsShaped(claims)) return 'root sent an identity this server cannot read';
    const refused = this.settings.kind === 'instance' ? admittedTo(this.settings.owner, payload.sub, claims) : undefined;
    if (refused) return refused;
    const rootSid = typeof payload.sid === 'string' ? payload.sid : kept?.rootSid;
    if (this.settings.kind === 'root-web' && !rootSid) return 'root named no session for this sign-in';
    const refresh = tokens.refresh_token ? encryptValue(tokens.refresh_token, this.settings.dataKey) : kept?.tokens.refresh;
    const id = tokens.id_token ? encryptValue(tokens.id_token, this.settings.dataKey) : kept?.tokens.id;
    if (!refresh || !id) return 'root gave this sign-in no way to stay signed in';
    return {
      sub: payload.sub,
      email: payload.email,
      claims,
      sessionAt,
      ...(begunAt === undefined ? {} : { begunAt }),
      claimsAt: payload.iat * 1000,
      accessExp: this.now() + (tokens.expires_in ?? 0) * 1000,
      ...(rootSid ? { rootSid } : {}),
      tokens: { access: encryptValue(tokens.access_token, this.settings.dataKey), refresh, id },
    };
  }

  async callback(currentUrl: URL, started: SignInStarted | undefined, held?: Pick<BrowserPerson, 'sub'> | undefined): Promise<SignedIn> {
    if (typeof started?.verifier !== 'string' || typeof started.state !== 'string' || typeof started.nonce !== 'string') {
      return { ok: false, status: 400, error: 'this sign-in did not start in this browser — sign in again from here' };
    }
    const confirming = started.confirming;
    let tokens: GrantedTokens;
    try {
      tokens = await client.authorizationCodeGrant(await this.config(), currentUrl, {
        pkceCodeVerifier: started.verifier, expectedState: started.state, expectedNonce: started.nonce, idTokenExpected: true, ...(confirming === undefined ? {} : { maxAge: CONFIRMING_MAX_AGE }),
      });
    } catch (err) {
      return refusedHere(reasonOf(err));
    }
    const person = this.personOf(tokens, this.now());
    if (typeof person === 'string') return refusedHere(person);
    if (confirming !== undefined) {
      const refused = confirmationProblem(confirming, tokens.claims()?.auth_time, person.sub, held?.sub);
      if (refused) return { ok: false, status: refused.status, error: refused.error };
      const next = safeNextPath(started.next);
      return { ok: true, person, confirming: true, ...(next ? { next } : {}) };
    }
    if (this.settings.kind === 'instance') {
      await this.keepAsRootSays(person);
    }
    const next = safeNextPath(started.next);
    const onlyApps = this.settings.kind === 'instance' && holdsOnlyApps(this.settings.owner, person.sub, person.claims);
    return { ok: true, person, ...(next ? { next } : {}), ...(onlyApps ? { onlyApps: true as const } : {}) };
  }

  private keepAsRootSays(person: BrowserPerson): Promise<void> {
    return this.store.accounts.savePersonFromRoot({ id: person.sub, email: person.email }, new Date(person.sessionAt).toISOString());
  }

  private async keepNewEmail(person: BrowserPerson): Promise<void> {
    if (this.settings.kind !== 'instance') return;
    const known = await this.store.accounts.getUserById(person.sub);
    if (known && known.email !== person.email) await this.keepAsRootSays(person);
  }

  due(person: BrowserPerson): boolean {
    return this.now() >= person.accessExp;
  }

  renew(person: BrowserPerson): Promise<Freshened> {
    const running = this.refreshing.get(person.tokens.refresh);
    if (running) return running;
    const renewing = this.refresh(person).finally(() => this.refreshing.delete(person.tokens.refresh));
    this.refreshing.set(person.tokens.refresh, renewing);
    return renewing;
  }

  private async refresh(person: BrowserPerson): Promise<Freshened> {
    let tokens: GrantedTokens;
    try {
      tokens = await client.refreshTokenGrant(await this.config(), decryptValue(person.tokens.refresh, this.settings.dataKey));
    } catch (err) {
      if (refusedByServer(err)) return 'ended';
      this.deps.dependency.failed('root', err);
      return 'kept';
    }
    const renewed = this.personOf(tokens, person.sessionAt, person);
    if (typeof renewed === 'string' || renewed.sub !== person.sub) return 'ended';
    await this.keepNewEmail(renewed);
    return renewed;
  }

  async end(person: BrowserPerson): Promise<string> {
    const config = await this.config();
    await client.tokenRevocation(config, decryptValue(person.tokens.refresh, this.settings.dataKey), { token_type_hint: 'refresh_token' });
    return client.buildEndSessionUrl(config, {
      id_token_hint: decryptValue(person.tokens.id, this.settings.dataKey),
      post_logout_redirect_uri: `${this.settings.publicUrl.replace(/\/+$/, '')}/`,
    }).href;
  }

  async backchannel(logoutToken: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
    if (typeof logoutToken !== 'string') return { ok: false, error: 'send the logout token as logout_token' };
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(logoutToken, await this.rootKeys(), { issuer: this.issuer, audience: this.settings.clientId, algorithms: [SIGNING_ALG], typ: LOGOUT_TYP, requiredClaims: ['exp', 'jti'] }));
    } catch (err) {
      return { ok: false, error: `the logout token could not be checked: ${(err as Error).message}` };
    }
    const events = payload.events as Record<string, unknown> | undefined;
    if (!events || typeof events[LOGOUT_EVENT] !== 'object' || typeof payload.sub !== 'string' || !payload.sub) return { ok: false, error: 'that is not a logout token' };
    const revoking = payload.koala_revoked_at !== undefined || payload.koala_why !== undefined;
    const event: AccessRevoked = {
      personId: payload.sub,
      at: String(payload.koala_revoked_at ?? ''),
      because: payload.koala_why as AccessRevoked['because'],
      ...(typeof payload.koala_project === 'string' ? { projectId: payload.koala_project } : {}),
      ...(typeof payload.koala_app === 'string' ? { appId: payload.koala_app } : {}),
      ...(payload.koala_left === true ? { left: true as const } : {}),
    };
    if (revoking && !revocationShaped(event)) return { ok: false, error: 'that is not a logout token' };
    if (!(await this.store.instances.takeLogoutToken(String(payload.jti), new Date(Number(payload.exp) * 1000)))) return { ok: false, error: 'that logout token was already taken' };
    if (!revoking) {
      if (typeof payload.sid === 'string') await new EdgeRevocations(this.store, this.now).recordSignInEnded(payload.sid);
      await this.deps.sessions.endOf(typeof payload.sid === 'string' ? { rootSid: payload.sid } : { sub: payload.sub });
      return { ok: true };
    }
    await this.deps.sessions.endOf(sessionsRevokedBy(event));
    const failed = await this.revocations.revoked(event);
    if (failed.length) return { ok: false, error: `not everything ${event.personId} held here could be revoked yet: ${failed.join('; ')}` };
    const leaves = this.settings.kind === 'instance' && event.personId !== this.settings.owner && (event.left === true || event.because === 'account-removed');
    if (leaves && (await this.store.platform.browserSessionsOf(event.personId)).length === 0) await this.store.accounts.deleteUser(event.personId);
    return { ok: true };
  }

  private runTokenOf(tokens: { access_token: string; refresh_token?: string | undefined; expires_in?: number | undefined }): RunToken {
    if (!tokens.refresh_token) throw new Error('root gave the run no way to renew its token');
    return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token, expiresAt: this.now() + (tokens.expires_in ?? 0) * 1000 };
  }

  async runToken(runId: string, personId: string, space?: string): Promise<RunToken> {
    const tokens = await client.genericGrantRequest(await this.config(), TOKEN_EXCHANGE, {
      subject_token: personId,
      subject_token_type: OWNER_TOKEN_TYPE,
      resource: runResourceOf(this.settings.clientId),
      koala_run: runId,
      ...(space ? { koala_space: space } : {}),
    }).catch((err: unknown) => { throw new Error(`root gave run ${runId} no token: ${reasonOf(err)}`); });
    return this.runTokenOf(tokens);
  }

  private rootKeys(): Promise<JWTVerifyGetKey> {
    this.keys ??= (async () => {
      const uri = (await this.config()).serverMetadata().jwks_uri;
      if (!uri) throw new Error('root names no keys in its discovery');
      return rootKeySet(new URL(uri));
    })();
    this.keys.catch(() => { this.keys = undefined; });
    return this.keys;
  }

  async checkRunToken(token: string): Promise<CheckedRunToken | string> {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, await this.rootKeys(), { issuer: this.issuer, audience: runResourceOf(this.settings.clientId), typ: ACCESS_JWT_TYP }));
    } catch (err) {
      return `the run token could not be checked: ${(err as Error).message}`;
    }
    const claims = payload[KOALA_CLAIMS];
    const space = payload.koala_space;
    if (typeof payload.sub !== 'string' || typeof payload.koala_run !== 'string' || !claimsShaped(claims) || (space !== undefined && typeof space !== 'string')) return 'the run token does not say whose run it is';
    return { personId: payload.sub, runId: payload.koala_run, claims, ...(typeof space === 'string' ? { space } : {}) };
  }

  async checkAppToken(token: string, deploymentId: string): Promise<CheckedAppToken | string> {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, await this.rootKeys(), {
        issuer: this.issuer,
        audience: appResourceOf(this.settings.clientId, deploymentId),
        algorithms: [SIGNING_ALG],
        typ: ACCESS_JWT_TYP,
      }));
    } catch (err) {
      return `the app token could not be checked: ${(err as Error).message}`;
    }
    const scopes = typeof payload.scope === 'string' ? payload.scope.split(/\s+/) : [];
    const claims = payload[KOALA_CLAIMS];
    if (
      !scopes.includes(APP_SCOPE)
      || typeof payload.client_id !== 'string' || !payload.client_id
      || typeof payload.koala_owner !== 'string' || !payload.koala_owner
      || typeof payload.koala_email !== 'string' || !payload.koala_email
      || payload.koala_deployment !== deploymentId
      || !claimsShaped(claims)
    ) {
      return 'that token does not carry valid claims for this app';
    }
    const name = typeof payload.koala_name === 'string' && payload.koala_name ? payload.koala_name : payload.koala_email.split('@')[0] || payload.koala_email;
    return {
      clientId: payload.client_id,
      ownerId: payload.koala_owner,
      email: payload.koala_email,
      name,
      deploymentId,
      claims,
      issuedAtMs: typeof payload.iat === 'number' ? payload.iat * 1000 : 0,
    };
  }

  async checkMachineToken(token: string): Promise<MachineAccess | string> {
    return checkMachineAccess(token, await this.rootKeys(), { issuer: this.issuer, audience: runResourceOf(this.settings.clientId), now: this.now() });
  }

  async checkCliToken(token: string): Promise<CheckedCliToken | string> {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, await this.rootKeys(), { issuer: this.issuer, audience: runResourceOf(this.settings.clientId), algorithms: [SIGNING_ALG], typ: ACCESS_JWT_TYP, requiredClaims: ['exp', 'sub'], currentDate: new Date(this.now()) }));
    } catch (err) {
      return `the CLI's token could not be checked: ${(err as Error).message}`;
    }
    const scopes = typeof payload.scope === 'string' ? payload.scope.split(/\s+/) : [];
    const claims = payload[KOALA_CLAIMS];
    if (!scopes.includes(CLI_TOKEN_SCOPE) || typeof payload.sub !== 'string' || !claimsShaped(claims) || typeof payload.koala_email !== 'string' || typeof payload.sid !== 'string') return 'that token is not the CLI\'s for this Koala';
    return { personId: payload.sub, email: payload.koala_email, claims, signIn: payload.sid, issuedAtMs: typeof payload.iat === 'number' ? payload.iat * 1000 : 0 };
  }

  async checkMetricsToken(token: string): Promise<MachineAccess | string> {
    return checkMetricsAccess(token, await this.rootKeys(), { issuer: this.issuer, audience: runResourceOf(this.settings.clientId), now: this.now() });
  }

  async renewRunToken(refreshToken: string): Promise<RunToken> {
    const tokens = await client.refreshTokenGrant(await this.config(), refreshToken, { resource: runResourceOf(this.settings.clientId) })
      .catch((err: unknown) => { throw new Error(`root renewed no run token: ${reasonOf(err)}`); });
    return this.runTokenOf(tokens);
  }

  async endRunToken(refreshToken: string): Promise<void> {
    await client.tokenRevocation(await this.config(), refreshToken, { token_type_hint: 'refresh_token' });
  }

  serviceToken(): Promise<string> {
    return this.client.serviceToken();
  }
}
