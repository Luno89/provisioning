import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { ROOT_CADDY_MOUNTS, ROOT_CADDYFILE_INSIDE } from '@koala/environments/caddy';
import { REPO } from '../testing/root-services-world.js';
import { ROOT_SERVICE_NAMES, rootServicesAsked, rootServicesAt, rootServiceSteps, rootServicesIn } from './root-services.js';

const KEY = 'k'.repeat(64);

describe('root\'s services, as steps', () => {
  it('are the compose files and addresses root runs them at, in this checkout', () => {
    const services = rootServicesAt(rootServicesIn('/opt/nowrinkles'), ['docker', 'compose'], () => KEY);
    expect(services.temporal).toMatchObject({ files: ['/opt/nowrinkles/docker-compose.temporal.yml'], address: '127.0.0.1:7233', namespace: 'default', tlsDir: '/opt/nowrinkles/apps/backend/data/temporal-tls', jwksFile: '/opt/nowrinkles/apps/backend/data/temporal-keys/temporal-jwks.json' });
    expect(services.mongo).toEqual({ files: ['/opt/nowrinkles/docker-compose.mongo.yml'], address: '127.0.0.1:27017' });
    expect(services.headscale).toEqual({ files: ['/opt/nowrinkles/docker-compose.headscale.yml'], url: 'http://127.0.0.1:8080' });
    expect(services.registry).toEqual({ files: ['/opt/nowrinkles/docker-compose.registry.yml'], push: '127.0.0.1:5000' });
    expect(services.mailpit).toEqual({ files: ['/opt/nowrinkles/docker-compose.mailpit.yml'], smtp: '127.0.0.1:1025', api: 'http://127.0.0.1:8025' });
    expect(services.caddy).toEqual({
      files: ['/opt/nowrinkles/docker-compose.caddy.yml'],
      admin: { socket: '/run/koala-caddy/admin.sock' },
      caddyfile: '/opt/nowrinkles/Caddyfile',
      routes: ['/opt/nowrinkles/apps/backend/data/caddy/apps', '/opt/nowrinkles/apps/backend/data/caddy/instances', '/opt/nowrinkles/apps/backend/data/caddy/instance-sites'],
    });
  });

  it('are the steps of the services named, in the order named, Temporal\'s keys before Temporal and each step once', () => {
    const services = rootServicesAt(rootServicesIn('/repo'), ['docker', 'compose'], () => KEY);
    expect(rootServiceSteps(services, ['temporal', 'mongo', 'headscale', 'registry']).map((step) => step.id)).toEqual(['temporal-tls', 'temporal-jwks', 'temporal', 'temporal-setup', 'mongo', 'headscale', 'registry']);
    expect(rootServiceSteps(services, ['temporal-keys', 'temporal']).map((step) => step.id)).toEqual(['temporal-tls', 'temporal-jwks', 'temporal', 'temporal-setup']);
    expect(rootServiceSteps(services, ['registry']).map((step) => step.id)).toEqual(['registry']);
    expect(rootServiceSteps(services, ['caddy']).map((step) => step.id)).toEqual(['caddy']);
    expect(rootServiceSteps(services, ['mailpit']).map((step) => step.id)).toEqual(['mailpit']);
    expect(ROOT_SERVICE_NAMES).toEqual(['temporal-keys', 'temporal', 'mongo', 'headscale', 'registry', 'caddy', 'mailpit']);
  });
});

describe('what the entry is asked to start', () => {
  it('is the compose program, as dev and the host each run compose, and the services in order', () => {
    expect(rootServicesAsked(['--compose', '/repo/bin/docker-compose', 'temporal', 'mongo'])).toEqual({ program: ['/repo/bin/docker-compose'], names: ['temporal', 'mongo'] });
    expect(rootServicesAsked(['--compose', 'docker compose', 'registry'])).toEqual({ program: ['docker', 'compose'], names: ['registry'] });
  });

  it('refuses a service it does not know, no compose program or no service, saying what it takes', () => {
    const usage = 'usage: root-services.ts --compose <compose program> <temporal-keys|temporal|mongo|headscale|registry|caddy|mailpit>...';
    expect(() => rootServicesAsked(['--compose', 'docker compose', 'mail'])).toThrow(`mail is not one of root's services; ${usage}`);
    expect(() => rootServicesAsked(['temporal'])).toThrow(`name the compose program to run them with; ${usage}`);
    expect(() => rootServicesAsked(['--compose', 'docker compose'])).toThrow(`name at least one service; ${usage}`);
  });

  it('mounts into Caddy what the container a test layer runs mounts, so a proof on one holds for the other', () => {
    const compose = parse(readFileSync(join(REPO, 'docker-compose.caddy.yml'), 'utf8')) as { services: { caddy: { volumes: string[] } } };
    const inside = new Map(compose.services.caddy.volumes.map((volume) => { const [, target = '', flags = ''] = volume.split(':'); return [target, flags.split(',').sort().join(',')] as const; }));
    expect(inside.get(ROOT_CADDYFILE_INSIDE)).toBe('ro,z');
    for (const mount of ROOT_CADDY_MOUNTS) expect(inside.get(mount.inside), mount.inside).toBe(mount.writable ? 'z' : 'ro,z');
  });
});
