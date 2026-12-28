import { EDGE_AGAIN_PATH, EDGE_APP_CALLBACK_PATH, EDGE_APP_START_PATH, EDGE_CALLBACK_PATH, EDGE_IDENTITY_HEADERS, EDGE_STRIPPED_HEADERS } from './edge-auth.js';

const LABEL_MAX = 63;

export const appLabel = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'app';

export const flatHost = (label: string, instance: string, domain: string): string => `${label}-${instance}.${domain}`;

export const nestedHost = (label: string, instance: string, domain: string): string => `${label}.${instance}.${domain}`;

export function labelOfFlat(host: string, instance: string, domain: string): string | undefined {
  const suffix = `-${instance}.${domain}`;
  return host.endsWith(suffix) && host.length > suffix.length ? host.slice(0, -suffix.length) : undefined;
}

export type AddressScope = { kind: 'group' | 'instance'; name: string };

export function addressScope(given: { group?: string | undefined; instance: string }): AddressScope {
  if (given.group) return { kind: 'group', name: given.group };
  return { kind: 'instance', name: given.instance };
}

export const inScope = (host: string, scope: AddressScope, domain: string): boolean => labelOfFlat(host, scope.name, domain) !== undefined;

export const offersNested = (scope: AddressScope): boolean => scope.kind === 'instance';

export function freeLabel(wanted: string, instance: string, taken: ReadonlySet<string>): string {
  const room = LABEL_MAX - instance.length - 1;
  const base = wanted.slice(0, room).replace(/-$/, '') || 'app';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, room - suffix.length).replace(/-$/, '')}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export const localHost = (label: string, port: number): string => `${label}.localhost:${port}`;

export function labelOfLocal(url: string | undefined, port: number): string | undefined {
  const found = url ? /^http:\/\/([a-z0-9-]+)\.localhost:(\d+)\/?$/.exec(url) : null;
  return found && Number(found[2]) === port ? found[1] : undefined;
}

export type EdgeSiteAuth = 'private' | 'public';

export interface EdgeSiteOptions {
  auth?: EdgeSiteAuth | undefined;
  authBackend?: string | undefined;
  signsIn?: boolean | undefined;
}

const CONNECTION_OPENS_WITHIN = '5s';

const proxyBlock = (backendTarget: string, proto: 'http' | 'https', indent: string): string =>
  `${indent}reverse_proxy ${backendTarget} {
${indent}\theader_up X-Forwarded-Proto ${proto}
${indent}\tlb_try_duration ${CONNECTION_OPENS_WITHIN}
${indent}\ttransport http {
${indent}\t\tread_timeout 0
${indent}\t\twrite_timeout 0
${indent}\t}
${indent}}`;

const stripInbound = EDGE_STRIPPED_HEADERS.map((name) => `\trequest_header -${name}`).join('\n');

const koalasOwn = (path: string, answeredBy: string, authBackend: string, proto: 'http' | 'https'): string => `	handle ${path} {
		rewrite * ${answeredBy}
		reverse_proxy ${authBackend} {
			header_up X-Forwarded-Host {host}
			header_up X-Forwarded-Proto ${proto}
		}
	}`;

export function edgeSite(
  hosts: readonly string[],
  backendTarget: string,
  proto: 'http' | 'https' = 'https',
  options: EdgeSiteOptions = {},
): string {
  const auth: EdgeSiteAuth = options.auth ?? 'private';
  const header = `${hosts.map((host) => `http://${host}`).join(', ')} {
${stripInbound}`;
  const authBackend = options.authBackend?.trim();
  if (!authBackend && (auth === 'private' || options.signsIn)) throw new Error('edgeSite requires authBackend when auth is private or Koala signs people in to the app');
  const signIn = authBackend ? `${koalasOwn(EDGE_APP_CALLBACK_PATH, EDGE_CALLBACK_PATH, authBackend, proto)}
${koalasOwn(EDGE_APP_START_PATH, EDGE_AGAIN_PATH, authBackend, proto)}` : '';
  if (auth === 'private') {
    const copyHeaders = EDGE_IDENTITY_HEADERS.join(' ');
    return `${header}
${signIn}
	handle {
		route {
			forward_auth ${authBackend} {
				uri /api/edge/auth
				header_up X-Forwarded-Proto ${proto}
				header_up -Upgrade
				header_up -Connection
				copy_headers ${copyHeaders}
			}
${proxyBlock(backendTarget, proto, '\t\t\t')}
		}
	}
}
`;
  }
  if (options.signsIn) {
    return `${header}
${signIn}
	handle {
${proxyBlock(backendTarget, proto, '\t\t')}
	}
}
`;
  }
  return `${header}
${proxyBlock(backendTarget, proto, '\t')}
}
`;
}
