import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import { caddyTlsSnippet, DNS_PROVIDERS } from '../../apps/backend/src/infrastructure/lib/dns-providers.js';
import { loadCaddyfile } from '@koala/environments/caddy';

const ROOT = resolve(import.meta.dirname, '..', '..');
const caddy = inject('caddy');

describe('root\'s Caddy, the image pinned for it', () => {
  it.each(DNS_PROVIDERS.map((provider) => [provider.label, provider] as const))('takes root\'s Caddyfile with the wildcard certificate over %s', async (_label, provider) => {
    writeFileSync(join(caddy.tls, 'koala.caddy'), caddyTlsSnippet('acme', provider));
    const answer = await loadCaddyfile({ socket: caddy.admin }, readFileSync(join(ROOT, 'Caddyfile'), 'utf8'));
    expect(answer.status, answer.body).toBe(200);
  });
});
