import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { localCommands } from '@koala/provision';
import { containersOn, throwawayLabels } from '@koala/provision/testing';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { ROOT_CADDY_FOLDERS, ROOT_CADDY_MOUNTS, ROOT_CADDYFILE_INSIDE } from '@koala/environments/caddy';
import { runCaddyFolder } from '@koala/environments/testing';
import type { RootServicePlaces } from '../wiring/root-services.js';

export const REPO = resolve(import.meta.dirname, '../../../../..');
export const COMPOSE = join(REPO, 'bin/docker-compose');

export interface RootServicesWorld {
  places: RootServicePlaces & { project: string };
  program: readonly [string, ...string[]];
  folder: string;
  override: (name: string, yaml: string) => string;
  down: () => Promise<void>;
}

export interface RootServicesOptions {
  headscalePolicy?: string;
}

function relaysByItself(folder: string): string {
  const file = join(folder, 'headscale-relay.env');
  execFileSync('bash', ['-c', '. "$1" && headscale_own_relay "$2" 127.0.0.1', 'relay', join(REPO, 'scripts/headscale-relay.sh'), file]);
  return readFileSync(file, 'utf8').trimEnd().split('\n').map((line) => {
    const at = line.indexOf('=');
    return `      ${line.slice(0, at)}: "${line.slice(at + 1).replace(/^"|"$/g, '')}"\n`;
  }).join('');
}

export async function rootServicesWorld(options: RootServicesOptions = {}): Promise<RootServicesWorld> {
  const folder = mkdtempSync(join(tmpdir(), 'koala-root-services-'));
  const [temporal, mongo, headscale, writer, reader, smtp, mailApi] = await Promise.all(Array.from({ length: 7 }, () => portToHandOn())) as [number, number, number, number, number, number, number];
  const id = randomUUID().slice(0, 8);
  const override = (name: string, yaml: string): string => {
    const file = join(folder, `${name}.yml`);
    writeFileSync(file, yaml);
    return file;
  };
  const composeEnv = join(folder, 'compose.env');
  writeFileSync(composeEnv, `MONGO_ROOT_PASSWORD=${randomUUID().replaceAll('-', '')}\nKOALA_GID=${process.getgid!()}\n`, { mode: 0o600 });
  const program = [COMPOSE, '--env-file', composeEnv] as const;
  const labelled = (name: string, services: readonly string[]): string => override(`${name}-labels`, ['services:', ...services.flatMap((service) => [`  ${service}:`, '    restart: "no"', '    labels:', ...Object.entries(throwawayLabels()).map(([key, value]) => `      ${key}: "${value}"`)]), ''].join('\n'));
  const held = (source: string, inside: string, mount: { writable?: boolean; relabel?: boolean } = {}): string =>
    `{ type: bind, source: "${source}", target: "${inside}", read_only: ${mount.writable !== true}, bind: { create_host_path: false${mount.relabel === true ? ', selinux: z' : ''} } }`;
  const caddyFolder = runCaddyFolder(`compose-${id}`);
  for (const inner of ROOT_CADDY_FOLDERS) mkdirSync(join(caddyFolder, inner), { recursive: true });
  copyFileSync(join(REPO, 'Caddyfile'), join(caddyFolder, 'Caddyfile'));
  writeFileSync(join(caddyFolder, 'tls', 'koala.caddy'), 'tls internal\n');
  const tlsDir = join(folder, 'temporal-tls');
  const places: RootServicesWorld['places'] = {
    project: `koala-root-services-${id}`,
    temporal: {
      files: [join(REPO, 'docker-compose.temporal.yml'), override('temporal', [
        'services:',
        '  temporal-keys:',
        `    volumes: !override [${held(join(folder, 'temporal-keys'), '/srv/.well-known')}]`,
        '  temporal:',
        `    ports: !override ["127.0.0.1:${temporal}:7233"]`,
        `    volumes: !override ["tf-data:/home/temporal/temporal", ${held(join(REPO, 'charts/instance/files/temporal-dynamic-config.yaml'), '/etc/temporal/config/dynamicconfig/docker.yaml')}, ${held(tlsDir, '/etc/temporal/tls')}]`,
        '',
      ].join('\n')), labelled('temporal', ['postgresql', 'temporal-keys', 'temporal-schema', 'temporal'])],
      address: `127.0.0.1:${temporal}`,
      namespace: 'default',
      tlsDir,
      jwksFile: join(folder, 'temporal-keys', 'temporal-jwks.json'),
    },
    mongo: {
      files: [join(REPO, 'docker-compose.mongo.yml'), override('mongo', `services:\n  mongodb:\n    ports: !override ["127.0.0.1:${mongo}:27017"]\n`), labelled('mongo', ['mongodb'])],
      address: `127.0.0.1:${mongo}`,
    },
    headscale: {
      files: [join(REPO, 'docker-compose.headscale.yml'), override('headscale', `services:\n  headscale:\n    container_name: koala-headscale-${id}\n    ports: !override ["127.0.0.1:${headscale}:8080"]\n    environment:\n${relaysByItself(folder)}`), labelled('headscale', ['headscale'])],
      url: `http://127.0.0.1:${headscale}`,
    },
    registry: {
      files: [join(REPO, 'docker-compose.registry.yml'), override('registry', [
        'services:',
        '  registry-writer:',
        `    container_name: koala-registry-writer-${id}`,
        `    ports: !override ["127.0.0.1:${writer}:5000"]`,
        '  registry-reader:',
        `    container_name: koala-registry-reader-${id}`,
        `    ports: !override ["127.0.0.1:${reader}:5000"]`,
        '',
      ].join('\n')), labelled('registry', ['registry-writer', 'registry-reader'])],
      push: `127.0.0.1:${writer}`,
    },
    caddy: {
      files: [join(REPO, 'docker-compose.caddy.yml'), override('caddy', [
        'services:',
        '  caddy:',
        `    container_name: koala-caddy-${id}`,
        '    network_mode: none',
        '    env_file: !reset []',
        '    volumes: !override',
        `      - ${held(join(caddyFolder, 'Caddyfile'), ROOT_CADDYFILE_INSIDE, { relabel: true })}`,
        ...ROOT_CADDY_MOUNTS.map((mount) => `      - ${held(join(caddyFolder, mount.folder), mount.inside, { writable: mount.writable, relabel: true })}`),
        '      - caddy-data:/data',
        '      - caddy-config:/config',
        '',
      ].join('\n')), labelled('caddy', ['caddy'])],
      admin: { socket: join(caddyFolder, 'admin', 'admin.sock') },
      caddyfile: join(caddyFolder, 'Caddyfile'),
      routes: ['apps', 'instances', 'instance-sites'].map((inner) => join(caddyFolder, inner)),
    },
    mailpit: {
      files: [join(REPO, 'docker-compose.mailpit.yml'), override('mailpit', `services:\n  mailpit:\n    container_name: koala-mailpit-${id}\n    ports: !override ["127.0.0.1:${smtp}:1025", "127.0.0.1:${mailApi}:8025"]\n`), labelled('mailpit', ['mailpit'])],
      smtp: `127.0.0.1:${smtp}`,
      api: `http://127.0.0.1:${mailApi}`,
    },
  };
  if (options.headscalePolicy !== undefined) {
    const config = join(folder, 'headscale-config');
    mkdirSync(config);
    copyFileSync(join(REPO, 'headscale/config/config.yaml'), join(config, 'config.yaml'));
    writeFileSync(join(config, 'acl.hujson'), options.headscalePolicy);
    places.headscale.files.push(override('headscale-policy', `services:\n  headscale:\n    volumes: !override [${held(config, '/etc/headscale', { relabel: true })}, "headscale-data:/var/lib/headscale"]\n`));
  }
  const down = async (): Promise<void> => {
    await containersOn(localCommands(process.env)).removeProject(places.project);
    rmSync(folder, { recursive: true, force: true });
    rmSync(caddyFolder, { recursive: true, force: true });
  };
  return { places, program, folder, override, down };
}
