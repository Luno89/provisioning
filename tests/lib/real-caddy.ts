import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sharedTmp } from '@koala/engine-core/testing/shared';
import { caddy } from '@koala/environments/caddy';
import { recordOf, TESTS_FOLDER } from '@koala/environments';
import { applyWorld, testCaddyPlace } from '@koala/environments/testing';
import { caddyTlsSnippet, DNS_PROVIDERS } from '../../apps/backend/src/infrastructure/lib/dns-providers.js';

declare module 'vitest' {
  export interface ProvidedContext {
    caddy: RealCaddyPlaces;
  }
}

export interface RealCaddyPlaces {
  admin: string;
  tls: string;
}

export interface RealCaddy {
  places: RealCaddyPlaces;
  stop(): Promise<void>;
}

export async function startCaddy(): Promise<RealCaddy> {
  const credentials = Object.fromEntries(DNS_PROVIDERS.flatMap((provider) => provider.credential.filter((field) => !field.optional)).map((field) => [field.env, 'k'.repeat(40)]));
  const place = testCaddyPlace(join(tmpdir(), 'caddy'), { tls: caddyTlsSnippet('internal'), env: credentials });
  const stop = await applyWorld([{ record: recordOf(caddy, place) }], process.env, join(sharedTmp(), TESTS_FOLDER));
  return { places: { admin: join(place.folder, 'admin', 'admin.sock'), tls: join(place.folder, 'tls') }, stop };
}
