import { at, listAt, textAt } from './json-shapes.js';
import { TRAEFIK_CHART_REPO } from './request-metrics.js';

const LOOPBACK = '127.0.0.1/32';

const single = (address: string): string => `${address}/${address.includes(':') ? 128 : 32}`;

export function trustedProxiesOf(nodes: unknown, edgeFrom: string | undefined): string[] {
  const items = listAt(nodes, 'items');
  if (items.length === 0) throw new Error('the cluster lists no nodes, so Traefik cannot be told which pod ranges its proxies come from');
  const ranges = items.flatMap((node) => {
    const name = textAt(node, 'metadata', 'name') ?? 'a node with no name';
    const many = listAt(node, 'spec', 'podCIDRs').filter((range): range is string => typeof range === 'string' && range !== '');
    const one = textAt(node, 'spec', 'podCIDR');
    const held = many.length > 0 ? many : one ? [one] : [];
    if (held.length === 0) throw new Error(`${name} names no pod range, so Traefik cannot be told which proxies to believe`);
    return held;
  });
  return [...new Set([LOOPBACK, ...ranges, ...(edgeFrom ? [single(edgeFrom)] : [])])];
}

const trustedAt = (values: unknown, entrypoint: 'web' | 'websecure'): string[] =>
  listAt(at(at(at(values, 'ports'), entrypoint), 'forwardedHeaders'), 'trustedIPs').filter((range): range is string => typeof range === 'string');

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && [...a].sort().every((value, index) => value === [...b].sort()[index]);

export function traefikTrusts(values: unknown, trusted: readonly string[]): boolean {
  const keepsClient = textAt(values, 'service', 'spec', 'externalTrafficPolicy') === 'Local';
  return keepsClient && sameSet(trustedAt(values, 'web'), trusted) && sameSet(trustedAt(values, 'websecure'), trusted);
}

export function ourTraefikTrustArgs(version: string, trusted: readonly string[]): string[] {
  const list = JSON.stringify(trusted);
  return [
    'upgrade', 'traefik', 'traefik', '--repo', TRAEFIK_CHART_REPO, '--version', version, '-n', 'traefik', '--reuse-values',
    '--set-json', `ports.web.forwardedHeaders.trustedIPs=${list}`,
    '--set-json', `ports.websecure.forwardedHeaders.trustedIPs=${list}`,
    '--set', 'service.spec.externalTrafficPolicy=Local',
  ];
}
