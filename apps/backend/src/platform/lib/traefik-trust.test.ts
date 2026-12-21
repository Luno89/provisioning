import { describe, expect, it } from 'vitest';
import { traefikTrusts, trustedProxiesOf } from './traefik-trust.js';

const nodes = (...ranges: (string[] | undefined)[]) => ({
  items: ranges.map((podCIDRs, at) => ({ metadata: { name: `node-${at}` }, spec: podCIDRs ? { podCIDR: podCIDRs[0], podCIDRs } : {} })),
});

describe('the proxies a cluster\'s Traefik believes about the address a person reached', () => {
  it('are the machine\'s own loopback, every pod range its nodes hold, and the address the person\'s Koala reaches it from', () => {
    expect(trustedProxiesOf(nodes(['10.42.0.0/24', 'fd00:42::/64'], ['10.42.1.0/24']), '100.64.0.7')).toEqual(['127.0.0.1/32', '10.42.0.0/24', 'fd00:42::/64', '10.42.1.0/24', '100.64.0.7/32']);
    expect(trustedProxiesOf(nodes(['10.42.0.0/24']), 'fd7a:115c:a1e0::7')).toEqual(['127.0.0.1/32', '10.42.0.0/24', 'fd7a:115c:a1e0::7/128']);
    expect(trustedProxiesOf(nodes(['10.42.0.0/24']), undefined)).toEqual(['127.0.0.1/32', '10.42.0.0/24']);
  });

  it('read an older node\'s single pod range', () => {
    expect(trustedProxiesOf({ items: [{ metadata: { name: 'old' }, spec: { podCIDR: '10.42.0.0/24' } }] }, undefined)).toEqual(['127.0.0.1/32', '10.42.0.0/24']);
  });

  it('are refused when a node names no pod range, saying which node', () => {
    expect(() => trustedProxiesOf(nodes(['10.42.0.0/24'], undefined), undefined)).toThrow('node-1 names no pod range');
    expect(() => trustedProxiesOf({ items: [] }, undefined)).toThrow('no nodes');
  });

  it('are already what a Traefik trusts only when both its entrypoints trust exactly them and it keeps the client\'s own address', () => {
    const trusted = ['127.0.0.1/32', '10.42.0.0/24'];
    const values = (web: string[], websecure: string[], policy: string | undefined) => ({
      ports: { web: { forwardedHeaders: { trustedIPs: web } }, websecure: { forwardedHeaders: { trustedIPs: websecure } } },
      service: { spec: { type: 'NodePort', ...(policy ? { externalTrafficPolicy: policy } : {}) } },
    });
    expect(traefikTrusts(values([...trusted].reverse(), trusted, 'Local'), trusted)).toBe(true);
    expect(traefikTrusts(values(trusted, [], 'Local'), trusted)).toBe(false);
    expect(traefikTrusts(values(trusted, trusted, undefined), trusted)).toBe(false);
    expect(traefikTrusts(values([...trusted, '100.64.0.9/32'], trusted, 'Local'), trusted)).toBe(false);
    expect(traefikTrusts({}, trusted)).toBe(false);
  });
});
