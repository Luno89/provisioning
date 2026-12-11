import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { localCommands, waiting, untilFound } from '@koala/provision';
import { containersOn, throwawayLabel } from '@koala/provision/testing';
import { caddyTlsSnippet, DNS_PROVIDERS } from '../../apps/backend/src/infrastructure/lib/dns-providers.js';
import { pinnedImage } from './pinned-image.js';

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

export interface Answer { status: number; body: string }

const ROOT = resolve(import.meta.dirname, '..', '..');

export function adminAnswer(socket: string, method: string, path: string, body?: string, headers: Record<string, string> = {}): Promise<Answer> {
  return new Promise((done, failed) => {
    const asked = request({ socketPath: socket, method, path, headers }, (answer) => {
      let said = '';
      answer.setEncoding('utf8');
      answer.on('data', (chunk: string) => { said += chunk; });
      answer.on('end', () => { done({ status: answer.statusCode ?? 0, body: said }); });
      answer.on('error', failed);
    });
    asked.on('error', failed);
    asked.end(body);
  });
}

export const loadCaddyfile = (places: RealCaddyPlaces, caddyfile: string): Promise<Answer> =>
  adminAnswer(places.admin, 'POST', '/load', caddyfile, { 'Content-Type': 'text/caddyfile', 'Cache-Control': 'must-revalidate' });

export async function startCaddy(): Promise<RealCaddy> {
  const containers = containersOn(localCommands(process.env));
  const folder = mkdtempSync(join(tmpdir(), 'koala-caddy-image-'));
  const name = `koala-caddy-image-${randomUUID().slice(0, 8)}`;
  const stop = async (): Promise<void> => {
    await containers.remove(name);
    rmSync(folder, { recursive: true, force: true });
  };
  try {
    for (const inner of ['tls', 'apps', 'instances', 'instance-sites', 'log', 'admin']) mkdirSync(join(folder, inner));
    copyFileSync(join(ROOT, 'Caddyfile'), join(folder, 'Caddyfile'));
    writeFileSync(join(folder, 'tls', 'koala.caddy'), caddyTlsSnippet('internal'));
    const credentials = DNS_PROVIDERS.flatMap((provider) => provider.credential.filter((field) => !field.optional)).flatMap((field) => ['-e', `${field.env}=${'k'.repeat(40)}`]);
    await containers.run(name, [...throwawayLabel(), '--network', 'none', ...credentials,
      '-e', 'INGRESS_DOMAIN=people.example', '-e', 'APP_DOMAIN=app.example', '-e', 'MESH_DOMAIN=mesh.example',
      '-v', `${join(folder, 'Caddyfile')}:/etc/caddy/Caddyfile:ro,z`, '-v', `${join(folder, 'tls')}:/etc/caddy/tls:ro,z`,
      '-v', `${join(folder, 'apps')}:/etc/caddy/apps:ro,z`, '-v', `${join(folder, 'instances')}:/etc/caddy/instances:ro,z`,
      '-v', `${join(folder, 'instance-sites')}:/etc/caddy/instance-sites:ro,z`, '-v', `${join(folder, 'log')}:/var/log/caddy:z`,
      '-v', `${join(folder, 'admin')}:/run/caddy-admin:z`,
      pinnedImage('ghcr.io/luno89/nowrinkles/caddy'), 'caddy', 'run', '--adapter', 'caddyfile', '--config', '/etc/caddy/Caddyfile']);
    const places = { admin: join(folder, 'admin', 'admin.sock'), tls: join(folder, 'tls') };
    await untilFound('root\'s Caddy to answer on its admin socket', async () => {
      if (!existsSync(places.admin)) return waiting('its admin socket is not there yet');
      const answer = await adminAnswer(places.admin, 'GET', '/config/');
      return answer.status === 200 ? true : waiting(`it answered ${answer.status}: ${answer.body}`);
    }, async () => {
      const status = await containers.status(name);
      if (status === undefined) return `the container ${name} is gone`;
      return status.state === 'running' ? undefined : `${name} is ${status.state} (exit code ${status.code}): ${await containers.logs(name, 15)}`;
    });
    return { places, stop };
  } catch (failure) {
    await stop();
    throw failure;
  }
}
