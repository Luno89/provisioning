import crypto from 'node:crypto';
import {
  arrivedOverHttps, authorize, decryptValue, looksEncrypted, principalOf,
  type AccessRevoked, type Claim, type ClaimSettings, type Database, type DeploymentMetadata, type Principal, type SecretKey, type UserMetadata,
} from '../../platform/index.js';
import {
  cookieFromHeader, EDGE_APP_CALLBACK_PATH, EDGE_HANDOFF_TTL_SECONDS, EDGE_REVOCATION_TTL_SECONDS, EDGE_START_PATH,
  edgeCookieName, formatEdgeSetCookie, identityHeadersOf, isBrowserRequest, matchesDeploymentHost, normalizeHost, safeAppPath,
  signEdgeCookie, verifyEdgeCookie,
} from '../lib/edge-auth.js';
import type { CheckedAppToken } from './RootSignIn.js';

export interface EdgeAuthDeps {
  db: Pick<Database, 'infrastructure' | 'platform' | 'instances' | 'accounts'>;
  sessionSecret: SecretKey;
  dataKey: SecretKey;
  publicUrl: string;
  claims: ClaimSettings;
  checkAppToken?: ((token: string, deploymentId: string) => Promise<CheckedAppToken | string>) | undefined;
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

  constructor(private readonly deps: EdgeAuthDeps) {
    this.now = deps.now ?? (() => Date.now());
  }

  private async deploymentAt(host: string): Promise<DeploymentMetadata | undefined> {
    const deployments = await this.deps.db.infrastructure.getDeployments();
    return deployments.find((dep) => matchesDeploymentHost(dep, host));
  }

  private edgeTokenOf(deployment: DeploymentMetadata): string | undefined {
    const raw = deployment.edgeAuthSecret;
    if (typeof raw !== 'string' || !raw) return undefined;
    return looksEncrypted(raw) ? decryptValue(raw, this.deps.dataKey) : raw;
  }

  private getBrowserSession(sid: string): Promise<{ person?: { sub?: string; email?: string; claims?: readonly Claim[]; sessionAt?: number } } | undefined> {
    return new Promise((resolve) => {
      this.deps.db.platform.browserSessions().get(sid, (err, found) => {
        if (err || !found || typeof found !== 'object') return resolve(undefined);
        resolve(found as { person?: { sub?: string; email?: string; claims?: readonly Claim[]; sessionAt?: number } });
      });
    });
  }

  private async isClientRevoked(clientId: string): Promise<boolean> {
    return (await this.deps.db.instances.oidcFind('EdgeRevokedClient', clientId)) !== undefined;
  }

  private async userRevokedAt(personId: string): Promise<number> {
    const record = await this.deps.db.instances.oidcFind('EdgeRevokedUser', personId);
    const at = typeof record?.at === 'number' ? record.at : 0;
    return Number.isFinite(at) ? at : 0;
  }

  async recordUserRevocation(event: AccessRevoked): Promise<void> {
    const at = Date.parse(event.at) || this.now();
    await this.deps.db.instances.oidcUpsert('EdgeRevokedUser', event.personId, { at }, EDGE_REVOCATION_TTL_SECONDS);
  }

  async recordClientRevocation(clientId: string): Promise<void> {
    await this.deps.db.instances.oidcUpsert('EdgeRevokedClient', clientId, { at: this.now() }, EDGE_REVOCATION_TTL_SECONDS);
  }

  async checkForwardAuth(input: ForwardAuthInput): Promise<EdgeAuthDecision> {
    const host = normalizeHost(input.host);
    if (!host) return { kind: 'deny', status: 403, error: 'Missing host.' };
    const deployment = await this.deploymentAt(host);
    if (!deployment) return { kind: 'deny', status: 403, error: 'No exposed app at this host.' };
    if (deployment.publicAccess === 'public') return { kind: 'allow', headers: {} };

    const bearer = bearerFrom(input.authorization);
    if (bearer) {
      if (!this.deps.checkAppToken) return { kind: 'deny', status: 401, error: 'This instance does not accept OAuth bearer tokens.' };
      const checked = await this.deps.checkAppToken(bearer, deployment.id);
      if (typeof checked === 'string') return { kind: 'deny', status: 401, error: checked };
      if (await this.isClientRevoked(checked.clientId)) return { kind: 'deny', status: 401, error: 'This OAuth client was revoked.' };
      const revokedAt = await this.userRevokedAt(checked.ownerId);
      if (revokedAt > 0 && checked.issuedAtMs <= revokedAt) return { kind: 'deny', status: 401, error: 'This token was issued before your sessions were revoked.' };
      const principal: Principal = { kind: 'person', id: checked.ownerId, claims: checked.claims };
      const decision = authorize(principal, 'use', { kind: 'deployment', ownerId: deployment.ownerId });
      if (!decision.allowed) return { kind: 'deny', status: 403, error: decision.error };
      return {
        kind: 'allow',
        headers: identityHeadersOf({ id: checked.ownerId, email: checked.email, name: checked.name, claims: checked.claims }, this.edgeTokenOf(deployment)),
      };
    }

    const secure = arrivedOverHttps(input.proto, input.secure === true);
    const cookieVal = cookieFromHeader(input.cookie, edgeCookieName(secure));
    const parsed = verifyEdgeCookie(cookieVal, this.deps.sessionSecret);
    if (parsed && parsed.host === host && parsed.dep === deployment.id) {
      const active = await this.getBrowserSession(parsed.sid);
      const person = active?.person;
      if (person && person.sub === parsed.sub && typeof person.email === 'string' && person.email) {
        const revokedAt = await this.userRevokedAt(person.sub);
        if (revokedAt === 0 || (person.sessionAt ?? parsed.at) > revokedAt) {
          const claims: readonly Claim[] = person.claims ?? principalOf({ id: person.sub }, this.deps.claims).claims;
          const principal: Principal = { kind: 'person', id: person.sub, claims };
          const decision = authorize(principal, 'use', { kind: 'deployment', ownerId: deployment.ownerId });
          if (!decision.allowed) return { kind: 'deny', status: 403, error: decision.error };
          return {
            kind: 'allow',
            headers: identityHeadersOf({ id: person.sub, email: person.email, claims }, this.edgeTokenOf(deployment)),
          };
        }
      }
    }

    if (isBrowserRequest(input.method, input.accept, input.secFetchMode)) {
      const origin = this.deps.publicUrl.replace(/\/+$/, '');
      const path = safeAppPath(input.uri);
      return {
        kind: 'redirect',
        location: `${origin}${EDGE_START_PATH}?host=${encodeURIComponent(host)}&path=${encodeURIComponent(path)}`,
      };
    }
    return { kind: 'deny', status: 401, error: 'Sign in through Koala or pass an OAuth Bearer token.' };
  }

  async startHandoff(
    signedIn: { sessionId: string; user: UserMetadata; principal?: Principal | undefined },
    rawHost: unknown,
    rawPath: unknown,
  ): Promise<{ ok: true; redirectTo: string } | { ok: false; status: number; error: string }> {
    const host = normalizeHost(typeof rawHost === 'string' ? rawHost : undefined);
    if (!host) return { ok: false, status: 400, error: 'Invalid app host.' };
    const deployment = await this.deploymentAt(host);
    if (!deployment) return { ok: false, status: 404, error: 'No exposed app at this host.' };
    const principal = signedIn.principal ?? principalOf(signedIn.user, this.deps.claims);
    const decision = authorize(principal, 'use', { kind: 'deployment', ownerId: deployment.ownerId });
    if (!decision.allowed) return { ok: false, status: decision.status, error: decision.error };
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
    return { ok: true, redirectTo: `${scheme}://${host}${EDGE_APP_CALLBACK_PATH}?code=${encodeURIComponent(code)}` };
  }

  async completeCallback(
    rawCode: unknown,
    rawHost: string | undefined,
    secure: boolean,
  ): Promise<{ ok: true; setCookie: string; redirectTo: string } | { ok: false; status: number; error: string }> {
    const code = typeof rawCode === 'string' && rawCode ? rawCode : undefined;
    const host = normalizeHost(rawHost);
    if (!code || !host) return { ok: false, status: 400, error: 'Missing edge sign-in code or host.' };
    const stored = await this.deps.db.instances.oidcFind('EdgeHandoff', code) as StoredHandoff | undefined;
    await this.deps.db.instances.oidcDestroy('EdgeHandoff', code);
    if (!stored || stored.host !== host) return { ok: false, status: 401, error: 'This edge sign-in link has expired or was already used.' };
    const signed = signEdgeCookie({
      sid: stored.sid,
      sub: stored.sub,
      host: stored.host,
      dep: stored.dep,
      at: this.now(),
    }, this.deps.sessionSecret);
    return {
      ok: true,
      setCookie: formatEdgeSetCookie(signed, secure),
      redirectTo: safeAppPath(stored.path),
    };
  }
}
