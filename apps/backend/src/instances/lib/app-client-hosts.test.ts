import { describe, expect, it } from 'vitest';
import { appClientAboutOf, redirectUrisForHosts } from './app-client-hosts.js';

describe('validating app OIDC hosts and building redirect URIs', () => {
  const scope = { instanceName: 'bo', domain: 'nowrinkles.app', allowLocalhost: true };

  it('builds https redirect URIs for flat and nested hosts owned by the instance', () => {
    const result = redirectUrisForHosts(['shop-bo.nowrinkles.app', 'shop.bo.nowrinkles.app'], ['/auth_oauth/signin'], scope);
    expect(result).toEqual({
      ok: true,
      redirectUris: [
        'https://shop-bo.nowrinkles.app/auth_oauth/signin',
        'https://shop.bo.nowrinkles.app/auth_oauth/signin',
      ],
    });
  });

  it('allows http *.localhost:<port> hosts when allowLocalhost is true and refuses them otherwise', () => {
    expect(redirectUrisForHosts(['http://shop.localhost:8080'], ['/auth_oauth/signin'], scope)).toEqual({
      ok: true,
      redirectUris: ['http://shop.localhost:8080/auth_oauth/signin'],
    });
    const refused = redirectUrisForHosts(['http://shop.localhost:8080'], ['/auth_oauth/signin'], { ...scope, allowLocalhost: false });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toContain('localhost');
  });

  it('refuses foreign hosts, other instances, and plain http on public hosts', () => {
    expect(redirectUrisForHosts(['https://attacker.example'], ['/auth_oauth/signin'], scope)).toMatchObject({ ok: false });
    expect(redirectUrisForHosts(['shop-other.nowrinkles.app'], ['/auth_oauth/signin'], scope)).toMatchObject({ ok: false });
    expect(redirectUrisForHosts(['http://shop-bo.nowrinkles.app'], ['/auth_oauth/signin'], scope)).toMatchObject({ ok: false });
    expect(redirectUrisForHosts(['shop.bo.nowrinkles.app/extra'], ['/auth_oauth/signin'], scope)).toMatchObject({ ok: false });
  });
});

describe('what a Koala says about an app as it registers or syncs its client', () => {
  it('takes the project it is on and the path it hears back-channel logout at, each optional', () => {
    expect(appClientAboutOf({})).toEqual({ ok: true, projectId: undefined, backChannelPath: undefined });
    expect(appClientAboutOf({ projectId: ' p-shop ', backChannelPath: '/oauth/backchannel-logout' })).toEqual({ ok: true, projectId: 'p-shop', backChannelPath: '/oauth/backchannel-logout' });
  });

  it('refuses a project that is not an id, and a path that is not the app\'s own, saying which', () => {
    expect(appClientAboutOf({ projectId: ' ' })).toEqual({ ok: false, error: 'send "projectId" as the id of the project the app is on, or leave it out' });
    for (const wrong of ['oauth', '//elsewhere.example/x', 'https://elsewhere.example/x', 7]) {
      expect(appClientAboutOf({ backChannelPath: wrong })).toEqual({ ok: false, error: 'send "backChannelPath" as a path of the app itself, starting with one "/", or leave it out' });
    }
  });
});
