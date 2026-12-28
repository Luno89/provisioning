import crypto from 'node:crypto';
import {
  arrivedOverHttps, authorize, principalOf,
  type AccessRevoked, type Claim, type ClaimSettings, type Database, type DeploymentMetadata, type Principal, type SecretKey, type UserMetadata,
} from '../../platform/index.js';
import { appKeepsLoginPage, appSessionPage, appSessionRefusedPage, type AppPage, type AppSession } from '../lib/app-session-page.js';
import {
  cookieFromHeader, EDGE_APP_CALLBACK_PATH, EDGE_APP_START_PATH, EDGE_HANDOFF_TTL_SECONDS, EDGE_START_PATH,
  edgeCookieName, formatEdgeSetCookie, identityHeadersOf, isBrowserRequest, matchedDeploymentOrigin, matchesDeploymentHost, normalizeHost, safeAppPath,
  signEdgeCookie, verifyEdgeCookie,
} from '../lib/edge-auth.js';
import { backChannelPathOf, moduleScriptOf } from '../../infrastructure/index.js';
import { appSignInSpecOf } from './AppSignIn.js';
import { EdgeRevocations } from './EdgeRevocations.js';
import type { RootSignIn } from './RootSignIn.js';

export interface PersonAtEdge {
  sub: string;
  email: string;
  claims: readonly Claim[];
  claimsAt: number;
}

export type HandOver = (deploymentId: string, person: PersonAtEdge) => Promise<AppSession>;

export interface EdgeAuthDeps {
  db: Pick<Database, 'infrastructure' | 'platform' | 'instances' | 'accounts'>;
  sessionSecret: SecretKey;
  dataKey: SecretKey;
  publicUrl: string;
  claims: ClaimSettings;
  appTokens?: Pick<RootSignIn, 'checkAppToken'> | undefined;
  handOver?: HandOver | undefined;
  endLive?: (() => Promise<void>) | undefined;
  now?: (() => number) | undefined;
}

export interface ForwardAuthInput {
  host?: string | undefined;
  uri?: string | undefined;
  proto?: string | undefined;
  method?: string | undefined;
  accept?: string | undefined;
  secFetchMode?: string | undefined;
  authorization?: string | undefined;
  cookie?: string | undefined;
  secure?: boolean | undefined;
}

export type EdgeAuthDecision =
  | { kind: 'allow'; headers: Record<string, string> }
  | { kind: 'redirect'; location: string }
  | { kind: 'deny'; status: 401 | 403; error: string };

export type EdgeCallback =
  | { ok: true; setCookie: string; redirectTo: string }
  | { ok: true; setCookie: string; page: AppPage }
  | { ok: false; status: number; error: string }
  | { ok: false; status: number; page: AppPage };

export type SignInAgain =
  | Exclude<EdgeAuthDecision, { kind: 'allow' }>
  | { kind: 'page'; page: AppPage };

interface HeldPerson {
  sub?: string;
  email?: string;
  claims?: readonly Claim[];
  sessionAt?: number;
  claimsAt?: number;
}

interface StoredHandoff {
  sid: string;
  sub: string;
  host: string;
  dep: string;
  path: string;
}

const bearerFrom = (header: string | undefined): string | undefined => {
  if (!header) return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1];
};

export class EdgeAuthService {
  private readonly now: () => number;
  private readonly revocations: EdgeRevocations;

  constructor(private readonly deps: EdgeAuthDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.revocations = new EdgeRevocations(deps.db, this.now);
  }

  private async deploymentAt(host: string): Promise<DeploymentMetadata | undefined> {
    const deployments = await this.deps.db.infrastructure.getDeployments();
    return deployments.find((dep) => matchesDeploymentHost(dep, host));
  }

  private getBrowserSession(sid: string): Promise<{ person?: HeldPerson } | undefined> {
    return new Promise((resolve) => {
      this.deps.db.platform.browserSessions().get(sid, (err, found) => {
        if (err || !found || typeof found !== 'object') return resolve(undefined);
        resolve(found as { person?: HeldPerson });
      });
    });
  }

  private async signedIn(sid: string, sub: string, since: number): Promise<PersonAtEdge | undefined> {
    const person = (await this.getBrowserSession(sid))?.person;
    if (!person || person.sub !== sub || typeof person.email !== 'string' || !person.email) return undefined;
    const revokedAt = await this.revocations.userRevokedAt(sub);
    const sessionAt = person.sessionAt ?? since;
    if (revokedAt !== 0 && sessionAt <= revokedAt) return undefined;
    return { sub, email: person.email, claims: person.claims ?? principalOf({ id: sub }, this.deps.claims).claims, claimsAt: person.claimsAt ?? sessionAt };
  }

  private startAt(host: string, rawPath: unknown): string {
    return `${this.deps.publicUrl.replace(/\/+$/, '')}${EDGE_START_PATH}?host=${encodeURIComponent(host)}&path=${encodeURIComponent(safeAppPath(rawPath))}`;
  }

  private useDecision(
    deployment: DeploymentMetadata,
    person: { id: string; email: string; name?: string | undefined; claims: readonly Claim[] },
  ): EdgeAuthDecision {
    const principal: Principal = { kind: 'person', id: person.id, claims: person.claims };
    const decision = authorize(principal, 'use', { kind: 'deployment', id: deployment.id, ownerId: deployment.ownerId });
    if (!decision.allowed) return { kind: 'deny', status: 403, error: decision.error };
    return { kind: 'allow', headers: identityHeadersOf(person) };
  }

  async recordUserRevocation(event: AccessRevoked): Promise<void> {
    await this.revocations.recordUserRevocation(event);
    await this.deps.endLive?.();
  }

  recordClientRevocation(clientId: string): Promise<void> {
    return this.revocations.recordClientRevocation(clientId);
  }

  async checkForwardAuth(input: ForwardAuthInput): Promise<EdgeAuthDecision> {
    const host = normalizeHost(input.host);
    if (!host) return { kind: 'deny', status: 403, error: 'Missing host.' };
    const deployment = await this.deploymentAt(host);
    if (!deployment) return { kind: 'deny', status: 403, error: 'No exposed app at this host.' };
    if (deployment.publicAccess === 'public') return { kind: 'allow', headers: {} };
    if (input.uri !== undefined) {
      const spec = await appSignInSpecOf(this.deps.db, deployment.appType);
      if (input.method === 'POST' && input.uri === backChannelPathOf(spec)) return { kind: 'allow', headers: {} };
      if (input.method === 'GET' && input.uri === moduleScriptOf(spec)) return { kind: 'allow', headers: {} };
    }

    const bearer = bearerFrom(input.authorization);
    if (bearer) {
      if (!this.deps.appTokens) return { kind: 'deny', status: 401, error: 'This instance does not accept OAuth bearer tokens.' };
      const checked = await this.deps.appTokens.checkAppToken(bearer, deployment.id);
      if (typeof checked === 'string') return { kind: 'deny', status: 401, error: checked };
      if (await this.revocations.isClientRevoked(checked.clientId)) return { kind: 'deny', status: 401, error: 'This OAuth client was revoked.' };
      const revokedAt = await this.revocations.userRevokedAt(checked.ownerId);
      if (revokedAt > 0 && checked.issuedAtMs <= revokedAt) return { kind: 'deny', status: 401, error: 'This token was issued before your sessions were revoked.' };
      return this.useDecision(deployment, { id: checked.ownerId, email: checked.email, name: checked.name, claims: checked.claims });
    }

    const secure = arrivedOverHttps(input.proto, input.secure === true);
    const cookieVal = cookieFromHeader(input.cookie, edgeCookieName(secure));
    const parsed = verifyEdgeCookie(cookieVal, this.deps.sessionSecret);
    if (parsed && parsed.host === host && parsed.dep === deployment.id) {
      const person = await this.signedIn(parsed.sid, parsed.sub, parsed.at);
      if (person) return this.useDecision(deployment, { id: person.sub, email: person.email, claims: person.claims });
    }

    if (isBrowserRequest(input.method, input.accept, input.secFetchMode)) return { kind: 'redirect', location: this.startAt(host, input.uri) };
    return { kind: 'deny', status: 401, error: 'Sign in through Koala or pass an OAuth Bearer token.' };
  }

  async startHandoff(
    signedIn: { sessionId: string; user: UserMetadata; principal?: Principal | undefined },
    rawHost: unknown,
    rawPath: unknown,
  ): Promise<{ ok: true; redirectTo: string } | { ok: false; status: number; error: string }> {
    const host = normalizeHost(typeof rawHost === 'string' ? rawHost : undefined);
    if (!host) return { ok: false, status: 400, error: 'Invalid app host.' };
    const principal = signedIn.principal ?? principalOf(signedIn.user, this.deps.claims);
    const deployment = await this.deploymentAt(host);
    const decision = authorize(principal, 'use', { kind: 'deployment', id: deployment?.id, ownerId: deployment?.ownerId });
    if (!decision.allowed) return { ok: false, status: decision.status, error: decision.error };
    if (!deployment) throw new Error(`the permissions table let ${principal.id} use an app at ${host}, where there is none`);
    const path = safeAppPath(rawPath);
    const code = crypto.randomBytes(32).toString('base64url');
    const handoff: StoredHandoff = {
      sid: signedIn.sessionId,
      sub: signedIn.user.id,
      host,
      dep: deployment.id,
      path,
    };
    await this.deps.db.instances.oidcUpsert('EdgeHandoff', code, handoff as unknown as Record<string, unknown>, EDGE_HANDOFF_TTL_SECONDS);
    const scheme = this.deps.publicUrl.startsWith('http://') ? 'http' : 'https';
    const origin = matchedDeploymentOrigin(deployment, host, scheme);
    return { ok: true, redirectTo: `${origin}${EDGE_APP_CALLBACK_PATH}?code=${encodeURIComponent(code)}` };
  }

  async completeCallback(
    rawCode: unknown,
    rawHost: string | undefined,
    secure: boolean,
  ): Promise<EdgeCallback> {
    const code = typeof rawCode === 'string' && rawCode ? rawCode : undefined;
    const host = normalizeHost(rawHost);
    if (!code || !host) return { ok: false, status: 400, error: 'Missing edge sign-in code or host.' };
    const stored = await this.deps.db.instances.oidcTake('EdgeHandoff', code) as StoredHandoff | undefined;
    if (!stored || stored.host !== host) return { ok: false, status: 401, error: 'This edge sign-in link has expired or was already used.' };
    const signed = signEdgeCookie({
      sid: stored.sid,
      sub: stored.sub,
      host: stored.host,
      dep: stored.dep,
      at: this.now(),
    }, this.deps.sessionSecret);
    const setCookie = formatEdgeSetCookie(signed, secure);
    const deployment = await this.signsInTo(host);
    if (!deployment) return { ok: true, setCookie, redirectTo: safeAppPath(stored.path) };
    const person = await this.signedIn(stored.sid, stored.sub, this.now());
    if (!person) return { ok: false, status: 401, error: 'Your sign-in to Koala ended on the way. Open the app again.' };
    const decision = this.useDecision(deployment, { id: person.sub, email: person.email, claims: person.claims });
    if (decision.kind === 'deny') return { ok: false, status: decision.status, error: decision.error };
    try {
      if (!this.deps.handOver) throw new Error('this Koala holds no client of root, so it cannot sign anyone in to an app');
      return { ok: true, setCookie, page: appSessionPage(deployment.name, await this.deps.handOver(deployment.id, person), stored.path) };
    } catch (err) {
      const again = `${EDGE_APP_START_PATH}?path=${encodeURIComponent(safeAppPath(stored.path))}`;
      return { ok: false, status: 503, page: appSessionRefusedPage(deployment.name, (err as Error).message, again) };
    }
  }

  private async signsInTo(host: string): Promise<DeploymentMetadata | undefined> {
    const deployment = await this.deploymentAt(host);
    if (!deployment || deployment.keepsOwnLogin) return undefined;
    return (await appSignInSpecOf(this.deps.db, deployment.appType))?.method === 'account' ? deployment : undefined;
  }

  async signInAgain(rawHost: string | undefined, rawPath: unknown): Promise<SignInAgain> {
    const host = normalizeHost(rawHost);
    const deployment = host ? await this.deploymentAt(host) : undefined;
    if (!host || !deployment) return { kind: 'deny', status: 403, error: 'No exposed app at this host.' };
    if (deployment.keepsOwnLogin) return { kind: 'page', page: appKeepsLoginPage(deployment.name) };
    return { kind: 'redirect', location: this.startAt(host, rawPath) };
  }
}
