import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeCommand, localCommands } from '@koala/provision';
import { containersOn, throwawayLabel } from '@koala/provision/testing';
import { testKeyEnv } from '../../platform/testing/keys.js';
import { COMPOSE, REPO, rootServicesWorld, type RootServicesWorld } from '../../platform/testing/root-services-world.js';
import { rootServices } from '../../scripts/root-services.js';

declare module 'vitest' {
  export interface ProvidedContext {
    mesh: RealMeshPlaces;
  }
}

export interface MeshPlace {
  url: string;
  apiKey: string;
}

export interface RealMeshPlaces {
  rootPolicy: MeshPlace;
  allowAll: MeshPlace;
  tailscale: string;
  tailscaled: string;
}

export interface RealMesh {
  places: RealMeshPlaces;
  stop(): Promise<void>;
}

export const ALLOW_ALL = '{ "acls": [{ "action": "accept", "src": ["*"], "dst": ["*:*"] }] }\n';

const pins = JSON.parse(readFileSync(join(REPO, 'dependencies.pins.json'), 'utf8')) as { components: Array<{ name: string; version?: string }> };
const TAILSCALE_IMAGE = `tailscale/tailscale:v${pins.components.find((pin) => pin.name === 'tailscale')?.version}`;

export async function startMesh(): Promise<RealMesh> {
  const commands = localCommands(process.env);
  const containers = containersOn(commands);
  const env = { ...process.env, ...testKeyEnv('mesh-isolation') };
  const folder = mkdtempSync(join(tmpdir(), 'koala-mesh-'));
  const worlds: RootServicesWorld[] = [];
  const stop = async (): Promise<void> => {
    for (const world of worlds.splice(0).reverse()) await world.down();
    rmSync(folder, { recursive: true, force: true });
  };

  const headscaleWith = async (policy?: string): Promise<MeshPlace> => {
    const world = await rootServicesWorld();
    worlds.push(world);
    if (policy !== undefined) {
      const config = join(world.folder, 'headscale-config');
      mkdirSync(config);
      copyFileSync(join(REPO, 'headscale/config/config.yaml'), join(config, 'config.yaml'));
      writeFileSync(join(config, 'acl.hujson'), policy);
      world.places.headscale.files.push(world.override('headscale-policy', `services:\n  headscale:\n    volumes: !override ["${config}:/etc/headscale:ro,z", "headscale-data:/var/lib/headscale"]\n`));
    }
    let shown = '';
    const started = await rootServices(['--compose', COMPOSE, 'headscale'], { places: world.places, env, terminal: { write: (text) => { shown += text; } } });
    if (!started) throw new Error(`root's Headscale did not start: ${shown}`);
    const headscale = (await commands.run(composeCommand({ program: [COMPOSE], files: world.places.headscale.files, project: world.places.project }, ['ps', '-q', 'headscale']), { line: () => undefined })).stdout.trim();
    const apiKey = (await containers.exec(headscale, ['headscale', 'apikeys', 'create', '--expiration', '87600h'])).trim();
    return { url: world.places.headscale.url, apiKey };
  };

  try {
    const rootPolicy = await headscaleWith();
    const allowAll = await headscaleWith(ALLOW_ALL);
    const binaries = `koala-mesh-binaries-${randomUUID().slice(0, 8)}`;
    try {
      await containers.run(binaries, [...throwawayLabel(), '--entrypoint', 'sleep', TAILSCALE_IMAGE, 'infinity']);
      await containers.copyOut(binaries, '/usr/local/bin/tailscale', join(folder, 'tailscale'));
      await containers.copyOut(binaries, '/usr/local/bin/tailscaled', join(folder, 'tailscaled'));
    } finally {
      await containers.remove(binaries);
    }
    return { places: { rootPolicy, allowAll, tailscale: join(folder, 'tailscale'), tailscaled: join(folder, 'tailscaled') }, stop };
  } catch (failure) {
    await stop();
    throw failure;
  }
}
