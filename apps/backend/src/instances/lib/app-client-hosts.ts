import { isAppPath } from '../../infrastructure/lib/sign-in-spec.js';
import { labelOfFlat, nestedHost } from './edge-addresses.js';

export interface AllowedAppHostScope {
  instanceName?: string | undefined;
  domain?: string | undefined;
  allowLocalhost: boolean;
}

const LOCALHOST_HOST = /^([a-z0-9-]+)\.localhost:(\d+)$/;
const LABEL = /^[a-z0-9-]+$/;

function parseHostEntry(raw: string): { proto?: 'http' | 'https'; host: string } | { error: string } {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return { error: 'host cannot be empty' };
  if (/^https?:\/\//.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return { error: `invalid host URL "${raw}"` };
    }
    if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
      return { error: `host "${raw}" must not include a path, query or credentials` };
    }
    return { proto: url.protocol === 'http:' ? 'http' : 'https', host: url.host };
  }
  if (trimmed.includes('/') || trimmed.includes('@') || trimmed.includes('?') || trimmed.includes('#') || /\s/.test(trimmed)) {
    return { error: `invalid host "${raw}"` };
  }
  return { host: trimmed };
}

function matchesInstanceDomain(host: string, instanceName: string, domain: string): boolean {
  const normalizedDomain = domain.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
  const normalizedInstance = instanceName.trim().toLowerCase();
  if (!normalizedDomain || !normalizedInstance) return false;
  if (labelOfFlat(host, normalizedInstance, normalizedDomain) !== undefined) return true;
  const suffix = `.${normalizedInstance}.${normalizedDomain}`;
  if (!host.endsWith(suffix)) return false;
  const label = host.slice(0, -suffix.length);
  return LABEL.test(label) && nestedHost(label, normalizedInstance, normalizedDomain) === host;
}

export function redirectUrisForHosts(
  hosts: readonly string[],
  redirectPaths: readonly string[],
  scope: AllowedAppHostScope,
): { ok: true; redirectUris: string[] } | { ok: false; error: string } {
  if (hosts.length === 0) return { ok: false, error: 'send at least one host for the app' };
  if (redirectPaths.length === 0) return { ok: false, error: 'no redirect paths defined for this app type' };
  const uris = new Set<string>();
  for (const raw of hosts) {
    const parsed = parseHostEntry(raw);
    if ('error' in parsed) return { ok: false, error: parsed.error };
    const localMatch = LOCALHOST_HOST.exec(parsed.host);
    if (localMatch) {
      if (!scope.allowLocalhost) return { ok: false, error: `host "${raw}" is a localhost address and is not allowed here` };
      const proto = parsed.proto ?? 'http';
      for (const redirectPath of redirectPaths) uris.add(`${proto}://${parsed.host}${redirectPath}`);
      continue;
    }
    if (parsed.proto === 'http') return { ok: false, error: `host "${raw}" must use https` };
    if (!scope.domain || !scope.instanceName) {
      return { ok: false, error: `host "${raw}" is not allowed: this instance has no public domain configured` };
    }
    if (!matchesInstanceDomain(parsed.host, scope.instanceName, scope.domain)) {
      return { ok: false, error: `host "${raw}" does not belong to ${scope.instanceName}.${scope.domain}` };
    }
    for (const redirectPath of redirectPaths) uris.add(`https://${parsed.host}${redirectPath}`);
  }
  return { ok: true, redirectUris: [...uris] };
}

const APP_BACK_CHANNEL_REFUSED = 'send "backChannelPath" as a path of the app itself, starting with one "/", or leave it out';
const APP_PROJECT_REFUSED = 'send "projectId" as the id of the project the app is on, or leave it out';

export type AppClientAboutRead =
  | { ok: true; projectId: string | undefined; backChannelPath: string | undefined }
  | { ok: false; error: string };

export const appClientAboutOf = (body: { projectId?: unknown; backChannelPath?: unknown }): AppClientAboutRead => {
  const { projectId, backChannelPath } = body;
  if (projectId !== undefined && (typeof projectId !== 'string' || !projectId.trim())) return { ok: false, error: APP_PROJECT_REFUSED };
  if (backChannelPath !== undefined && (typeof backChannelPath !== 'string' || !isAppPath(backChannelPath))) return { ok: false, error: APP_BACK_CHANNEL_REFUSED };
  return { ok: true, projectId: projectId?.trim(), backChannelPath };
};
