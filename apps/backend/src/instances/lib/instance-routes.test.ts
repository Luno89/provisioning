import { describe, expect, it } from 'vitest';
import { certificateCovers, instanceRouteFiles, issuingProblem, wantedRoutes, withoutCredentials } from './instance-routes.js';

describe('instance routes', () => {
  it('sends the person\'s own address to their backend and their flat app addresses to their edge', () => {
    const { handles, site } = instanceRouteFiles({ name: 'luno', meshIp: '100.64.0.7', nested: false }, 'koala.dev');
    expect(handles).toContain('@instance_luno host luno.koala.dev');
    expect(handles).toContain('reverse_proxy 100.64.0.7:30320');
    expect(handles).toContain('@apps_luno header_regexp Host ^[a-z0-9-]+-luno\\.koala\\.dev(:[0-9]+)?$');
    expect(handles).toContain('reverse_proxy 100.64.0.7:30321');
    expect(handles).toContain('read_timeout 0');
    expect(site).toBeNull();
  });

  it('gives nested addresses a site of their own, with its own certificate', () => {
    const { site } = instanceRouteFiles({ name: 'luno', meshIp: '100.64.0.7', nested: true }, 'koala.dev');
    expect(site).toMatch(/^\*\.luno\.koala\.dev \{/);
    expect(site).toContain('import koala_tls');
    expect(site).toContain('reverse_proxy 100.64.0.7:30321');
  });

  it('sends the apps of each group the instance holds to its edge, and writes nothing more without one', () => {
    const none = instanceRouteFiles({ name: 'luno', meshIp: '100.64.0.7', nested: false }, 'koala.dev').handles;
    expect(none.match(/header_regexp/g)).toHaveLength(1);
    const { handles } = instanceRouteFiles({ name: 'luno', meshIp: '100.64.0.7', nested: false, groups: ['acme', 'globex'] }, 'koala.dev');
    expect(handles).toContain('@apps_acme header_regexp Host ^[a-z0-9-]+-acme\\.koala\\.dev(:[0-9]+)?$');
    expect(handles).toContain('handle @apps_acme {');
    expect(handles).toContain('@apps_globex header_regexp Host ^[a-z0-9-]+-globex\\.koala\\.dev(:[0-9]+)?$');
    expect(handles.match(/reverse_proxy 100\.64\.0\.7:30321/g)).toHaveLength(3);
    expect(instanceRouteFiles({ name: 'luno', meshIp: '100.64.0.7', nested: false, groups: ['bad-name', 'x { }'] }, 'koala.dev').handles.match(/header_regexp/g)).toHaveLength(1);
  });

  it('refuses an upstream that is not on the mesh', () => {
    expect(() => instanceRouteFiles({ name: 'luno', meshIp: '10.0.0.1', nested: false }, 'koala.dev')).toThrow(/not a mesh address/);
    expect(() => instanceRouteFiles({ name: 'luno', meshIp: '100.64.0.7 { }', nested: false }, 'koala.dev')).toThrow(/not a mesh address/);
  });
});

describe('the routes root wants', () => {
  it('routes only ready instances with a name and a mesh address', () => {
    const wanted = wantedRoutes([
      { name: 'luno', meshIp: '100.64.0.7', status: 'ready', addresses: { nested: true } },
      { name: 'sam', meshIp: '100.64.0.8', status: 'installing' },
      { name: 'kim', status: 'ready' },
      { meshIp: '100.64.0.9', status: 'ready' },
    ], 'koala.dev');
    expect([...wanted.handles.keys()]).toEqual(['luno.caddy']);
    expect([...wanted.sites.keys()]).toEqual(['luno.caddy']);
  });

  it('keeps routing an instance that was ready while it upgrades itself and after an upgrade it rolled back, but not one never set up or paused', () => {
    const served = '2026-10-23T00:00:00.000Z';
    const wanted = wantedRoutes([
      { name: 'up', meshIp: '100.64.0.1', status: 'installing', servedAt: served },
      { name: 'back', meshIp: '100.64.0.2', status: 'failed', servedAt: served },
      { name: 'fresh', meshIp: '100.64.0.3', status: 'installing' },
      { name: 'broken', meshIp: '100.64.0.4', status: 'failed' },
      { name: 'stopped', meshIp: '100.64.0.5', status: 'paused', servedAt: served },
    ], 'koala.dev');
    expect([...wanted.handles.keys()]).toEqual(['up.caddy', 'back.caddy']);
  });

  it('routes a fresh Koala once its chart is put on its machine so its machine can reach it during initial setup, and stops routing if that install fails or the Koala is being removed', () => {
    const wanted = wantedRoutes([
      { name: 'setting-up', meshIp: '100.64.0.1', status: 'installing', install: { state: 'installing', revision: 1 } },
      { name: 'not-put-yet', meshIp: '100.64.0.2', status: 'installing', install: { state: 'installing' } },
      { name: 'install-failed', meshIp: '100.64.0.3', status: 'failed', install: { state: 'failed', revision: 1 } },
      { name: 'leaving', meshIp: '100.64.0.4', status: 'installing', install: { state: 'installing', revision: 1 }, removing: { at: '2026-12-17T00:00:00.000Z', why: 'removed' } },
    ], 'koala.dev');
    expect([...wanted.handles.keys()]).toEqual(['setting-up.caddy']);
  });

  it('passes an instance\'s groups through to its routes', () => {
    const wanted = wantedRoutes([{ name: 'luno', meshIp: '100.64.0.7', status: 'ready', groups: [{ projectId: 'p1', name: 'acme' }] }], 'koala.dev');
    expect(wanted.handles.get('luno.caddy')).toContain('@apps_acme header_regexp Host ^[a-z0-9-]+-acme\\.koala\\.dev(:[0-9]+)?$');
  });

  it('knows when the nested certificate is served', () => {
    expect(certificateCovers('DNS:*.luno.koala.dev', 'luno', 'koala.dev')).toBe(true);
    expect(certificateCovers('DNS:*.koala.dev, DNS:koala.dev', 'luno', 'koala.dev')).toBe(false);
    expect(certificateCovers(undefined, 'luno', 'koala.dev')).toBe(false);
  });

  it('says why a certificate is not issued yet, from Caddy\'s log', () => {
    const log = [
      JSON.stringify({ level: 'info', msg: 'obtaining certificate', identifier: '*.luno.koala.dev' }),
      JSON.stringify({ level: 'error', identifier: '*.luno.koala.dev', error: 'HTTP 429 urn:ietf:params:acme:error:rateLimited - too many certificates already issued' }),
      JSON.stringify({ level: 'error', identifier: '*.sam.koala.dev', error: 'other' }),
    ].join('\n');
    expect(issuingProblem(log, 'luno', 'koala.dev')).toMatch(/weekly limit/);
    expect(issuingProblem(log, 'kim', 'koala.dev')).toBeUndefined();
  });

  it('never passes on a credential Caddy\'s DNS module wrote into its error', () => {
    const token = 'cfat_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLM';
    const log = JSON.stringify({ level: 'error', identifier: '*.luno.koala.dev', error: `presenting for challenge: API token '${token}' appears invalid; key="short"` });
    const said = issuingProblem(log, 'luno', 'koala.dev') ?? '';
    expect(said).not.toContain(token);
    expect(said).not.toContain('short');
    expect(said).toContain("API token '[hidden]' appears invalid");
    expect(withoutCredentials(`retry with ${token} later`)).toBe('retry with [hidden] later');
    expect(withoutCredentials('HTTP 429 urn:ietf:params:acme:error:rateLimited')).toBe('HTTP 429 urn:ietf:params:acme:error:rateLimited');
  });
});
