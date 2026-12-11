import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { caddyAdminAnswer, type CaddyAdmin, type CaddyPlace } from '../src/caddy/caddy.js';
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
    args: JSON.stringify([...(options.args ?? ['--network', 'none']), '--user', `0:${process.getgid!()}`]),
  };
}

export const runCaddyFolder = (name: string, env: NodeJS.ProcessEnv = process.env): string => join(env.TMPDIR ?? tmpdir(), `caddy-${name}`);

const hostsIn = (config: unknown): string[] => {
  if (Array.isArray(config)) return config.flatMap(hostsIn);
  if (config === null || typeof config !== 'object') return [];
  return Object.entries(config).flatMap(([key, value]) => (key === 'host' && Array.isArray(value) ? value.map(String) : hostsIn(value)));
};

export async function caddyHostsServed(admin: CaddyAdmin, suffix: string): Promise<string[]> {
  const answer = await caddyAdminAnswer(admin, 'GET', '/config/');
  return hostsIn(JSON.parse(answer.body)).filter((host) => host.endsWith(suffix)).sort();
}
