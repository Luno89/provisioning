import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { localCommands } from '@koala/provision';
import { containersOn } from '@koala/provision/testing';
import { describe, expect, it } from 'vitest';
import { caddyTlsSnippet, DNS_PROVIDERS } from '../../apps/backend/src/infrastructure/lib/dns-providers.js';
import { pinnedImage } from '../lib/pinned-image.js';

const ROOT = resolve(import.meta.dirname, '..', '..');
const containers = containersOn(localCommands(process.env));

describe('root\'s Caddy, the image pinned for it', () => {
  it.each(DNS_PROVIDERS.map((provider) => [provider.label, provider] as const))('takes root\'s Caddyfile with the wildcard certificate over %s', async (_label, provider) => {
    const folder = mkdtempSync(join(tmpdir(), `caddy-image-${provider.name}-`));
    for (const inner of ['tls', 'apps', 'instances', 'instance-sites', 'log']) mkdirSync(join(folder, inner));
    copyFileSync(join(ROOT, 'Caddyfile'), join(folder, 'Caddyfile'));
    writeFileSync(join(folder, 'tls', 'koala.caddy'), caddyTlsSnippet('acme', provider));
    const env = provider.credential.filter((field) => !field.optional).flatMap((field) => ['-e', `${field.env}=${'k'.repeat(40)}`]);
    const said = await containers.runToEnd([...env, '-e', 'INGRESS_DOMAIN=people.example', '-e', 'APP_DOMAIN=app.example', '-e', 'MESH_DOMAIN=mesh.example',
      '-v', `${join(folder, 'Caddyfile')}:/etc/caddy/Caddyfile:ro,z`, '-v', `${join(folder, 'tls')}:/etc/caddy/tls:ro,z`,
      '-v', `${join(folder, 'apps')}:/etc/caddy/apps:ro,z`, '-v', `${join(folder, 'instances')}:/etc/caddy/instances:ro,z`,
      '-v', `${join(folder, 'instance-sites')}:/etc/caddy/instance-sites:ro,z`, '-v', `${join(folder, 'log')}:/var/log/caddy:z`,
      pinnedImage('ghcr.io/luno89/nowrinkles/caddy'), 'caddy', 'validate', '--adapter', 'caddyfile', '--config', '/etc/caddy/Caddyfile']);
    expect(said).toMatch(/Valid configuration/);
  });
});
