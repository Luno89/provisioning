import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { CaddyPlace } from '../src/caddy/caddy.js';
import { pinnedImage } from './pinned-image.js';

export const ROOT_CADDYFILE = join(import.meta.dirname, '..', '..', '..', 'Caddyfile');

export const ROOT_CADDY_IMAGE = 'ghcr.io/luno89/nowrinkles/caddy';

export interface TestCaddyOptions {
  tls?: string;
  env?: Readonly<Record<string, string>>;
  args?: readonly string[];
  caddyfile?: string;
}

export function testCaddyPlace(folder: string, options: TestCaddyOptions = {}): CaddyPlace {
  return {
    image: pinnedImage(ROOT_CADDY_IMAGE),
    name: `koala-caddy-${randomUUID().slice(0, 8)}`,
    folder,
    caddyfile: options.caddyfile ?? ROOT_CADDYFILE,
    tls: options.tls ?? 'tls internal\n',
    env: JSON.stringify({ INGRESS_DOMAIN: 'people.example', APP_DOMAIN: 'app.example', MESH_DOMAIN: 'mesh.example', ...options.env }),
    args: JSON.stringify(options.args ?? ['--network', 'none']),
  };
}
