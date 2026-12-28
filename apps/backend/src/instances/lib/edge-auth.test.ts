import { describe, expect, it } from 'vitest';
import {
  cookieFromHeader, deploymentPublicHosts, edgeCookieName, formatEdgeSetCookie, identityHeadersOf, isBrowserRequest,
  matchesDeploymentHost, normalizeHost, safeAppPath, signEdgeCookie, verifyEdgeCookie,
} from './edge-auth.js';

describe('edge identity helpers', () => {
  const secret = { current: 'current-secret-key-at-least-32-chars', previous: ['previous-secret-key-at-least-32-chars'] };

  it('signs and verifies host-bound edge cookies across key rotation and rejects tampering', () => {
    const payload = { sid: 'sess-1', sub: 'u-1', host: 'odoo-desk.nowrinkles.app', dep: 'dep-1', at: 1_700_000_000_000 };
    const signed = signEdgeCookie(payload, secret);
    expect(verifyEdgeCookie(signed, secret)).toEqual(payload);
    expect(verifyEdgeCookie(`${signed}x`, secret)).toBeUndefined();
    expect(verifyEdgeCookie(signEdgeCookie(payload, 'previous-secret-key-at-least-32-chars'), secret)).toEqual(payload);
    expect(verifyEdgeCookie(signEdgeCookie(payload, 'other-secret-key'), secret)).toBeUndefined();
  });

  it('uses __Host- cookie prefix on HTTPS and plain cookie on HTTP', () => {
    expect(edgeCookieName(true)).toBe('__Host-koala_edge');
    expect(edgeCookieName(false)).toBe('koala_edge');
    expect(formatEdgeSetCookie('val', true)).toBe('__Host-koala_edge=val; Path=/; HttpOnly; SameSite=Lax; Secure');
    expect(formatEdgeSetCookie('val', false)).toBe('koala_edge=val; Path=/; HttpOnly; SameSite=Lax');
    expect(cookieFromHeader('a=1; __Host-koala_edge=tok.sig; b=2', '__Host-koala_edge')).toBe('tok.sig');
  });

  it('matches flat, nested, and preview public hostnames of exposed deployments only', () => {
    const dep = {
      isExposedPublicly: true,
      publicHostname: 'shop-desk.nowrinkles.app',
      publicExposureUrl: 'https://shop.desk.nowrinkles.app',
      previewPublicUrl: 'https://shop-preview.desk.nowrinkles.app',
    };
    expect(deploymentPublicHosts(dep)).toEqual([
      'shop-desk.nowrinkles.app',
      'shop.desk.nowrinkles.app',
      'shop-preview.desk.nowrinkles.app',
      'shop-preview-desk.nowrinkles.app',
    ]);
    expect(matchesDeploymentHost(dep, 'shop.desk.nowrinkles.app')).toBe(true);
    expect(matchesDeploymentHost(dep, 'shop-desk.nowrinkles.app')).toBe(true);
    expect(matchesDeploymentHost(dep, 'other-desk.nowrinkles.app')).toBe(false);
    expect(matchesDeploymentHost({ ...dep, isExposedPublicly: false }, 'shop-desk.nowrinkles.app')).toBe(false);
  });

  it('distinguishes browser navigation from API calls and sanitizes paths and hosts', () => {
    expect(isBrowserRequest('GET', 'text/html,application/xhtml+xml', undefined)).toBe(true);
    expect(isBrowserRequest('GET', '*/*', 'navigate')).toBe(true);
    expect(isBrowserRequest('POST', 'text/html', undefined)).toBe(false);
    expect(isBrowserRequest('GET', 'application/json', undefined)).toBe(false);
    expect(safeAppPath('/web?db=main#action=1')).toBe('/web?db=main#action=1');
    expect(safeAppPath('//evil.com')).toBe('/');
    expect(safeAppPath('https://evil.com')).toBe('/');
    expect(normalizeHost('Odoo-Desk.nowrinkles.app:443')).toBe('odoo-desk.nowrinkles.app');
    expect(normalizeHost('bad host')).toBeUndefined();
  });

  it('sends no one to another site however a browser would read the path, and keeps every path of the app', () => {
    for (const path of ['/\t/evil.example', '/\t\\evil.example', '\t//evil.example', '/\\evil.example', '///evil.example', '/\t/[', '/\r\nSet-Cookie: a=b', '', 7, undefined]) {
      expect(safeAppPath(path), JSON.stringify(path)).toBe('/');
    }
    for (const path of ['/', '/web?next=//evil.example', '/a//b', '/%09/evil.example', '/web?db=main#action=1']) expect(safeAppPath(path)).toBe(path);
  });

  it('builds verified identity headers with no shared edge token', () => {
    expect(identityHeadersOf({ id: 'u1', email: 'alice@example.com', claims: [{ role: 'person' }, { role: 'instance-owner' }] })).toEqual({
      'X-Koala-User': 'u1',
      'X-Koala-Email': 'alice@example.com',
      'X-Koala-Name': 'alice',
      'X-Koala-Roles': 'person,instance-owner',
    });
  });
});
