import crypto from 'node:crypto';
import { ignore } from '@koala/engine-core/failures';
import { cookieNamed } from '../../platform/lib/auth.js';
import { ringOf, type SecretKey } from '../../platform/lib/crypto.js';
import type { Claim, DeploymentMetadata } from '../../platform/index.js';

export const EDGE_COOKIE_NAME = 'koala_edge';
export const EDGE_AUTH_PATH = '/api/edge/auth';
export const EDGE_START_PATH = '/api/edge/start';
export const EDGE_CALLBACK_PATH = '/api/edge/callback';
export const EDGE_AGAIN_PATH = '/api/edge/again';
export { EDGE_APP_CALLBACK_PATH, EDGE_APP_START_PATH } from '../../infrastructure/lib/sign-in-spec.js';
export const EDGE_HANDOFF_TTL_SECONDS = 60;
export const EDGE_REVOCATION_TTL_SECONDS = 20 * 60;

export const EDGE_IDENTITY_HEADERS = [
  'X-Koala-User',
  'X-Koala-Email',
  'X-Koala-Name',
  'X-Koala-Roles',
] as const;

export const EDGE_STRIPPED_HEADERS = [
  'X-Koala-*',
  'X-Auth-Request-User',
  'X-Auth-Request-Email',
  'X-Forwarded-User',
  'X-Forwarded-Email',
  'Remote-User',
  'Remote-Email',
] as const;

export interface EdgeCookiePayload {
  sid: string;
  sub: string;
  host: string;
  dep: string;
  at: number;
}

const deriveKey = (raw: string): Buffer =>
  Buffer.from(crypto.hkdfSync('sha256', raw, 'koala-edge-identity', 'cookie', 32));

const keysOf = (secret: SecretKey): { current: Buffer; all: Buffer[] } => {
  const ring = ringOf(secret);
  const current = deriveKey(ring.current);
  return { current, all: [current, ...(ring.previous ?? []).map(deriveKey)] };
};

const signBytes = (data: string, key: Buffer): string =>
  crypto.createHmac('sha256', key).update(data).digest('base64url');

export function signEdgeCookie(payload: EdgeCookiePayload, secret: SecretKey): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${encoded}.${signBytes(encoded, keysOf(secret).current)}`;
}

export function verifyEdgeCookie(raw: string | undefined, secret: SecretKey): EdgeCookiePayload | undefined {
  if (!raw) return undefined;
  const dot = raw.indexOf('.');
  if (dot <= 0 || dot !== raw.lastIndexOf('.')) return undefined;
  const encoded = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  if (!sig) return undefined;
  const sigBuf = Buffer.from(sig);
  const valid = keysOf(secret).all.some((key) => {
    const expected = Buffer.from(signBytes(encoded, key));
    return expected.length === sigBuf.length && crypto.timingSafeEqual(expected, sigBuf);
  });
  if (!valid) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<EdgeCookiePayload>;
    if (
      typeof parsed.sid !== 'string' || !parsed.sid
      || typeof parsed.sub !== 'string' || !parsed.sub
      || typeof parsed.host !== 'string' || !parsed.host
      || typeof parsed.dep !== 'string' || !parsed.dep
      || typeof parsed.at !== 'number' || !Number.isFinite(parsed.at)
    ) return undefined;
    return parsed as EdgeCookiePayload;
  } catch (err) {
    return ignore('malformed edge cookie JSON is treated as unauthenticated')(err);
  }
}

export function cookieFromHeader(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

export function edgeCookieName(secure: boolean): string {
  return cookieNamed(EDGE_COOKIE_NAME, secure);
}

export function formatEdgeSetCookie(value: string, secure: boolean): string {
  const name = edgeCookieName(secure);
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

export function normalizeHost(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const first = raw.split(',')[0]?.trim().toLowerCase();
  if (!first) return undefined;
  const colon = first.lastIndexOf(':');
  const host = colon > 0 && /^\d+$/.test(first.slice(colon + 1)) ? first.slice(0, colon) : first;
  return /^[a-z0-9.-]+$/.test(host) ? host : undefined;
}

const AN_APP = 'https://app.invalid';

export function safeAppPath(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.startsWith('/') || /[\r\n]/.test(raw)) return '/';
  return URL.canParse(raw, AN_APP) && new URL(raw, AN_APP).origin === AN_APP ? raw : '/';
}

export function isBrowserRequest(method: string | undefined, accept: string | undefined, secFetchMode: string | undefined): boolean {
  const upper = (method ?? 'GET').toUpperCase();
  if (upper !== 'GET' && upper !== 'HEAD') return false;
  if (secFetchMode === 'navigate') return true;
  return typeof accept === 'string' && accept.toLowerCase().includes('text/html');
}

export function hostOfUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch (err) {
    return ignore('unparseable stored exposure URL contributes no host')(err);
  }
}

export function deploymentPublicHosts(deployment: Pick<DeploymentMetadata, 'publicHostname' | 'publicExposureUrl' | 'previewPublicUrl'>): string[] {
  const hosts = new Set<string>();
  const flat = normalizeHost(deployment.publicHostname);
  if (flat) hosts.add(flat);
  const shown = hostOfUrl(deployment.publicExposureUrl);
  if (shown) hosts.add(shown);
  const preview = hostOfUrl(deployment.previewPublicUrl);
  if (preview) {
    hosts.add(preview);
    if (flat && shown && shown !== flat) {
      const label = preview.split('.')[0];
      const suffix = flat.slice(flat.indexOf('-'));
      if (label && suffix.startsWith('-')) hosts.add(`${label}${suffix}`);
    }
  }
  return [...hosts];
}

export function deploymentLocalHosts(deployment: Pick<DeploymentMetadata, 'localExposureUrl' | 'previewLocalUrl'>): string[] {
  const hosts = new Set<string>();
  const main = hostOfUrl(deployment.localExposureUrl);
  if (main) hosts.add(main);
  const preview = hostOfUrl(deployment.previewLocalUrl);
  if (preview) hosts.add(preview);
  return [...hosts];
}

export function matchesDeploymentHost(
  deployment: Pick<DeploymentMetadata, 'isExposedPublicly' | 'publicHostname' | 'publicExposureUrl' | 'previewPublicUrl' | 'isExposedLocally' | 'localExposureUrl' | 'previewLocalUrl'>,
  host: string,
): boolean {
  const lower = host.toLowerCase();
  if (deployment.isExposedPublicly && deploymentPublicHosts(deployment).includes(lower)) return true;
  if (deployment.isExposedLocally && deploymentLocalHosts(deployment).includes(lower)) return true;
  return false;
}

export function matchedDeploymentOrigin(
  deployment: Pick<DeploymentMetadata, 'isExposedLocally' | 'localExposureUrl' | 'previewLocalUrl'>,
  host: string,
  publicScheme: 'http' | 'https',
): string {
  const lower = host.toLowerCase();
  if (deployment.isExposedLocally) {
    for (const candidate of [deployment.localExposureUrl, deployment.previewLocalUrl]) {
      if (!candidate) continue;
      try {
        const parsed = new URL(candidate);
        if (parsed.hostname.toLowerCase() === lower) return parsed.origin;
      } catch (err) {
        ignore('unparseable local exposure URL falls back to public origin')(err);
      }
    }
  }
  return `${publicScheme}://${lower}`;
}

export function identityHeadersOf(user: { id: string; email: string; name?: string | undefined; claims: readonly Claim[] }): Record<string, string> {
  const name = user.name?.trim() || user.email.split('@')[0] || user.email;
  const roles = [...new Set(user.claims.map((claim) => claim.role))].join(',');
  return {
    'X-Koala-User': user.id,
    'X-Koala-Email': user.email,
    'X-Koala-Name': name,
    'X-Koala-Roles': roles,
  };
}
