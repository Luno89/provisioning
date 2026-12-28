import { describe, expect, it } from 'vitest';
import { addressScope, inScope, offersNested, appLabel, edgeSite, flatHost, freeLabel, labelOfFlat, labelOfLocal, localHost, nestedHost } from './edge-addresses.js';

describe('the addresses an instance gives its apps', () => {
  it('makes flat and nested names from the app\'s name', () => {
    expect(appLabel('My Shop!')).toBe('my-shop');
    expect(flatHost('my-shop', 'luno', 'koala.dev')).toBe('my-shop-luno.koala.dev');
    expect(nestedHost('my-shop', 'luno', 'koala.dev')).toBe('my-shop.luno.koala.dev');
    expect(labelOfFlat('my-shop-luno.koala.dev', 'luno', 'koala.dev')).toBe('my-shop');
    expect(labelOfFlat('my-shop.koala.dev', 'luno', 'koala.dev')).toBeUndefined();
  });

  it('gives a second app with the same label a number, and keeps every label inside DNS\'s limit', () => {
    expect(freeLabel('shop', 'luno', new Set())).toBe('shop');
    expect(freeLabel('shop', 'luno', new Set(['shop', 'shop-2']))).toBe('shop-3');
    const long = freeLabel('a'.repeat(80), 'luno', new Set());
    expect(`${long}-luno`.length).toBeLessThanOrEqual(63);
    expect(`${freeLabel('a'.repeat(80), 'luno', new Set([long]))}-luno`.length).toBeLessThanOrEqual(63);
  });

  it('serves every address of an app from one plain-http block, gated by forward_auth by default, passing on the host the person reached', () => {
    const site = edgeSite(['shop-luno.koala.dev', 'shop.luno.koala.dev'], '100.64.0.9:31080', 'https', { authBackend: '127.0.0.1:3001' });
    expect(site).toMatch(/^http:\/\/shop-luno\.koala\.dev, http:\/\/shop\.luno\.koala\.dev \{/);
    expect(site).toContain('handle /.koala/auth/callback');
    expect(site).toContain('rewrite * /api/edge/callback');
    expect(site).toContain('request_header -X-Koala-*');
    expect(site).toContain('forward_auth 127.0.0.1:3001');
    expect(site).toContain('uri /api/edge/auth');
    expect(site).toContain('copy_headers X-Koala-User X-Koala-Email X-Koala-Name X-Koala-Roles');
    expect(site).toContain('reverse_proxy 100.64.0.9:31080');
    expect(site).not.toContain('header_up Host');
    expect(site).toContain('header_up X-Forwarded-Proto https');
    expect(site.indexOf('request_header -X-Koala-*')).toBeLessThan(site.indexOf('handle'));
    expect(site.indexOf('forward_auth')).toBeLessThan(site.indexOf('reverse_proxy 100.64.0.9:31080'));
  });

  it('asks whether someone may in without passing on that they ask for a live connection, which only the app opens', () => {
    const site = edgeSite(['shop-luno.koala.dev'], '100.64.0.9:31080', 'https', { authBackend: '127.0.0.1:3001' });
    const [asking, passingOn] = site.slice(site.indexOf('forward_auth')).split('reverse_proxy');
    for (const header of ['Upgrade', 'Connection']) {
      expect(asking).toContain(`header_up -${header}\n`);
      expect(passingOn).not.toContain(`header_up -${header}`);
    }
  });

  it('refuses to render a private site without an explicit authBackend', () => {
    expect(() => edgeSite(['shop-luno.koala.dev'], '100.64.0.9:31080')).toThrow(/authBackend/);
  });

  it('serves explicit public opt-in apps without forward_auth while still stripping every inbound X-Koala-* header', () => {
    const site = edgeSite(['site-luno.koala.dev'], '100.64.0.9:31080', 'https', { auth: 'public' });
    expect(site).not.toContain('header_up Host');
    expect(site).not.toContain('forward_auth');
    expect(site).not.toContain('/.koala/auth/callback');
    expect(site).toContain('request_header -X-Koala-*');
    expect(site.indexOf('request_header -X-Koala-*')).toBeLessThan(site.indexOf('reverse_proxy'));
    expect(site).toContain('reverse_proxy 100.64.0.9:31080');
  });

  it('takes someone who asks to sign in with Koala on the app\'s address back through Koala, outside its own gate, on a public app too when Koala signs people in to it', () => {
    const again = 'handle /.koala/auth/start {\n\t\trewrite * /api/edge/again\n';
    const gated = edgeSite(['music-luno.koala.dev'], '100.64.0.9:31080', 'https', { authBackend: '127.0.0.1:3001' });
    expect(gated).toContain(again);
    expect(gated.indexOf(again)).toBeLessThan(gated.indexOf('forward_auth'));
    const open = edgeSite(['music-luno.koala.dev'], '100.64.0.9:31080', 'https', { auth: 'public', authBackend: '127.0.0.1:3001', signsIn: true });
    expect(open).toContain(again);
    expect(open).toContain('handle /.koala/auth/callback');
    expect(open).not.toContain('forward_auth');
    expect(open).toContain('reverse_proxy 100.64.0.9:31080');
    expect(edgeSite(['site-luno.koala.dev'], '100.64.0.9:31080', 'https', { auth: 'public', authBackend: '127.0.0.1:3001' })).not.toContain('/.koala/');
    expect(() => edgeSite(['music-luno.koala.dev'], '100.64.0.9:31080', 'https', { auth: 'public', signsIn: true })).toThrow(/authBackend/);
  });

  it('keeps opening a connection to the app\'s machine for a moment when it is refused, so a request made while its Traefik is replaced is answered', () => {
    const opening = 'lb_try_duration 5s\n';
    expect(edgeSite(['site-luno.koala.dev'], '100.64.0.9:31080', 'https', { auth: 'public' })).toContain(opening);
    expect(edgeSite(['shop-luno.koala.dev'], '100.64.0.9:31080', 'https', { authBackend: '127.0.0.1:3001' }).split(opening)).toHaveLength(2);
  });

  it('gates an app on this computer at <label>.localhost behind forward_auth by default while stripping inbound X-Koala-* headers', () => {
    const site = edgeSite([localHost('tabbyapi', 8000)], 'traefik.kube-system.svc.cluster.local:80', 'http', { authBackend: '127.0.0.1:3001' });
    expect(site).not.toContain('header_up Host');
    expect(site).toMatch(/^http:\/\/tabbyapi\.localhost:8000 \{/);
    expect(site).toContain('forward_auth 127.0.0.1:3001');
    expect(site).toContain('handle /.koala/auth/callback');
    expect(site).toContain('request_header -X-Koala-*');
    expect(site.indexOf('request_header -X-Koala-*')).toBeLessThan(site.indexOf('handle'));
    expect(site).toContain('header_up X-Forwarded-Proto http\n');
  });

  it('reads the label back from a local address only when it is on the same port, so an app keeps the address it had', () => {
    expect(labelOfLocal('http://tabbyapi-production.localhost:8000', 8000)).toBe('tabbyapi-production');
    expect(labelOfLocal('http://tabbyapi-production.localhost:8000/', 8000)).toBe('tabbyapi-production');
    expect(labelOfLocal('http://tabbyapi.localhost:8001', 8000)).toBeUndefined();
    expect(labelOfLocal('https://shop-luno.koala.dev', 8000)).toBeUndefined();
    expect(labelOfLocal(undefined, 8000)).toBeUndefined();
  });
});

describe('whose addresses an app takes', () => {
  it('takes its project\'s group while the project is shared, else the instance\'s name', () => {
    expect(addressScope({ group: 'acme', instance: 'luno' })).toEqual({ kind: 'group', name: 'acme' });
    expect(addressScope({ instance: 'luno' })).toEqual({ kind: 'instance', name: 'luno' });
  });

  it('keeps a stored address only while it belongs to the scope, which is what moves an app when its project is shared or taken back', () => {
    const group = addressScope({ group: 'acme', instance: 'luno' });
    const owner = addressScope({ instance: 'luno' });
    expect(inScope('shop-acme.koala.dev', group, 'koala.dev')).toBe(true);
    expect(inScope('shop-luno.koala.dev', group, 'koala.dev')).toBe(false);
    expect(inScope('shop-acme.koala.dev', owner, 'koala.dev')).toBe(false);
    expect(inScope('shop-luno.koala.dev', owner, 'koala.dev')).toBe(true);
  });

  it('offers nested addresses only under the owner\'s own name, never under a group', () => {
    expect(offersNested(addressScope({ instance: 'luno' }))).toBe(true);
    expect(offersNested(addressScope({ group: 'acme', instance: 'luno' }))).toBe(false);
  });
});
