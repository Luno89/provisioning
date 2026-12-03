import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { BlockList, isIPv6 } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { composeCommand, localCommands, waiting, waitUntil } from '@koala/provision';
import { containersOn, throwawayLabel } from '@koala/provision/testing';
import { testKeyEnv } from '../../platform/testing/keys.js';
import { testDataDir } from '../../platform/testing/data-dir.js';
import { COMPOSE, REPO, rootServicesWorld, type RootServicesWorld } from '../../platform/testing/root-services-world.js';
import { rootServices } from '../../scripts/root-services.js';
import { HeadscaleService } from './HeadscaleService.js';

const commands = localCommands(process.env);
const containers = containersOn(commands);
const env = { ...process.env, ...testKeyEnv('mesh-isolation') };
const pins = JSON.parse(readFileSync(join(REPO, 'dependencies.pins.json'), 'utf8')) as { components: Array<{ name: string; version?: string }> };
const TAILSCALE_IMAGE = `tailscale/tailscale:v${pins.components.find((pin) => pin.name === 'tailscale')?.version}`;
const ALLOW_ALL = '{ "acls": [{ "action": "accept", "src": ["*"], "dst": ["*:*"] }] }\n';

const made: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const down of made.splice(0).reverse()) await down();
});

type NodeName = 'A1' | 'A2' | 'B1' | 'B2' | 'ROOT';
const PERSON_OF: Record<Exclude<NodeName, 'ROOT'>, 'A' | 'B'> = { A1: 'A', A2: 'A', B1: 'B', B2: 'B' };

interface Status {
  BackendState: string;
  Self?: { HostName: string; TailscaleIPs?: string[] };
  Peer?: Record<string, { HostName: string; TailscaleIPs?: string[] }>;
}

interface NodeView {
  addresses: string[];
  peers: NodeName[];
  acceptedFrom: string[];
}

interface MeshWorld {
  world: RootServicesWorld;
  headscale: string;
  url: string;
}

async function meshWith(policy?: string): Promise<MeshWorld> {
  const world = await rootServicesWorld();
  made.push(world.down);
  if (policy !== undefined) {
    const config = join(world.folder, 'headscale-config');
    mkdirSync(config);
    copyFileSync(join(REPO, 'headscale/config/config.yaml'), join(config, 'config.yaml'));
    writeFileSync(join(config, 'acl.hujson'), policy);
    world.places.headscale.files.push(world.override('headscale-policy', `services:\n  headscale:\n    volumes: !override ["${config}:/etc/headscale:ro,z", "headscale-data:/var/lib/headscale"]\n`));
  }
  let shown = '';
  const started = await rootServices(['--compose', COMPOSE, 'headscale'], { places: world.places, env, terminal: { write: (text) => { shown += text; } } });
  expect(started, shown).toBe(true);
  const headscale = (await commands.run(composeCommand({ program: [COMPOSE], files: world.places.headscale.files, project: world.places.project }, ['ps', '-q', 'headscale']), { line: () => undefined })).stdout.trim();
  return { world, headscale, url: world.places.headscale.url };
}

async function rootKey(mesh: MeshWorld): Promise<string> {
  await containers.exec(mesh.headscale, ['headscale', 'users', 'create', 'platform-root']);
  const users = JSON.parse(await containers.exec(mesh.headscale, ['headscale', 'users', 'list', '-o', 'json'])) as Array<{ id: number | string; name: string }>;
  const root = users.find((user) => user.name === 'platform-root');
  if (!root) throw new Error(`Headscale lists no platform-root user after making it: ${JSON.stringify(users)}`);
  const created = JSON.parse(await containers.exec(mesh.headscale, ['headscale', 'preauthkeys', 'create', '--user', String(root.id), '--tags', 'tag:platform', '--expiration', '10m', '-o', 'json'])) as { key: string };
  return created.key;
}

async function joined(mesh: MeshWorld, run: string, name: NodeName, key: string): Promise<string> {
  const container = `koala-mesh-${run}-${name.toLowerCase()}`;
  made.push(() => containers.remove(container));
  await containers.run(container, [
    ...throwawayLabel(),
    '--network', 'host',
    '-e', `TS_AUTHKEY=${key}`,
    '-e', `TS_HOSTNAME=${hostOf(run, name)}`,
    '-e', 'TS_USERSPACE=true',
    '-e', 'TS_STATE_DIR=/var/lib/tailscale',
    '-e', `TS_SOCKET=/tmp/${name.toLowerCase()}.sock`,
    '-e', `TS_EXTRA_ARGS=--login-server=${mesh.url}`,
    '-e', 'TS_TAILSCALED_EXTRA_ARGS=--port=0',
    TAILSCALE_IMAGE,
  ]);
  return container;
}

const hostOf = (run: string, name: NodeName): string => `${name.toLowerCase()}-${run}`;

async function stopped(containerNames: string[]): Promise<string | undefined> {
  for (const name of containerNames) {
    const status = await containers.status(name);
    if (status === undefined) return `the container ${name} is gone`;
    if (status.state !== 'running' && status.state !== 'created' && status.state !== 'restarting') {
      return `the container ${name} is ${status.state} (exit code ${status.code}): ${await containers.logs(name, 15)}`;
    }
  }
  return undefined;
}

async function statusOf(container: string, name: NodeName): Promise<Status> {
  return JSON.parse(await containers.exec(container, ['tailscale', `--socket=/tmp/${name.toLowerCase()}.sock`, 'status', '--json'])) as Status;
}

async function filterSourcesOf(container: string, name: NodeName): Promise<string[]> {
  const netmap = JSON.parse(await containers.exec(container, ['tailscale', `--socket=/tmp/${name.toLowerCase()}.sock`, 'debug', 'netmap'])) as { PacketFilterRules?: Array<{ SrcIPs?: string[] }> | null };
  return (netmap.PacketFilterRules ?? []).flatMap((rule) => rule.SrcIPs ?? []);
}

async function online(mesh: MeshWorld, name: NodeName, container: string, everyone: string[]): Promise<string[]> {
  return waitUntil(`${name} on the mesh`, async () => {
    const status = await statusOf(container, name);
    const addresses = status.Self?.TailscaleIPs ?? [];
    return status.BackendState === 'Running' && addresses.length > 0 ? addresses : waiting(`its state is ${status.BackendState}`);
  }, () => stopped([...everyone, mesh.headscale]));
}

function accepts(sources: string[], address: string): boolean {
  const list = new BlockList();
  for (const source of sources) {
    if (source === '*') return true;
    const [from, to] = source.split('-');
    const [prefix, bits] = from!.split('/');
    const type = isIPv6(prefix!) ? 'ipv6' : 'ipv4';
    if (to !== undefined) list.addRange(from!, to, type);
    else if (bits === undefined) list.addAddress(prefix!, type);
    else list.addSubnet(prefix!, Number(bits), type);
  }
  return list.check(address, isIPv6(address) ? 'ipv6' : 'ipv4');
}

async function meshViews(mesh: MeshWorld): Promise<Record<NodeName, NodeView>> {
  const run = randomUUID().slice(0, 8);
  const headscale = new HeadscaleService('mesh-isolation', { headscaleUrl: mesh.url, headscaleApiKey: await containers.exec(mesh.headscale, ['headscale', 'apikeys', 'create', '--expiration', '1h']) }, testDataDir());
  const people = { A: `person-a-${run}`, B: `person-b-${run}` };
  const nodes: Partial<Record<NodeName, string>> = {};
  const addresses: Partial<Record<NodeName, string[]>> = {};
  for (const name of ['A1', 'A2', 'B1', 'B2'] as const) {
    nodes[name] = await joined(mesh, run, name, (await headscale.createPreAuthKey(people[PERSON_OF[name]], { reusable: false })).key);
  }
  await Promise.all((['A1', 'A2', 'B1', 'B2'] as const).map(async (name) => { addresses[name] = await online(mesh, name, nodes[name]!, Object.values(nodes)); }));
  nodes.ROOT = await joined(mesh, run, 'ROOT', await rootKey(mesh));
  const containerNames = Object.values(nodes);
  addresses.ROOT = await online(mesh, 'ROOT', nodes.ROOT, containerNames);

  const nameOfHost = new Map((Object.keys(nodes) as NodeName[]).map((name) => [hostOf(run, name), name]));
  const views: Partial<Record<NodeName, NodeView>> = {};
  await Promise.all((Object.keys(nodes) as NodeName[]).map(async (name) => {
    const peers = await waitUntil(`${name}'s map of the mesh after root joined last`, async () => {
      const seen = Object.values((await statusOf(nodes[name]!, name)).Peer ?? {}).map((peer) => nameOfHost.get(peer.HostName) ?? peer.HostName as NodeName);
      return name === 'ROOT' || seen.includes('ROOT') ? seen : waiting(`it lists ${seen.join(', ') || 'no peers'} and not root yet`);
    }, () => stopped([...containerNames, mesh.headscale]));
    views[name] = { addresses: addresses[name]!, peers: [...peers].sort(), acceptedFrom: await filterSourcesOf(nodes[name]!, name) };
  }));
  return views as Record<NodeName, NodeView>;
}

function crossings(views: Record<NodeName, NodeView>): string[] {
  const found: string[] = [];
  for (const [mine, theirs] of [['A', 'B'], ['B', 'A']] as const) {
    const own = (['A1', 'A2', 'B1', 'B2'] as const).filter((name) => PERSON_OF[name] === mine);
    const others = (['A1', 'A2', 'B1', 'B2'] as const).filter((name) => PERSON_OF[name] === theirs);
    for (const node of own) {
      for (const other of others) {
        if (views[node].peers.includes(other)) found.push(`${node} lists ${other} as a peer`);
        for (const address of views[other].addresses) {
          if (accepts(views[node].acceptedFrom, address)) found.push(`${node}'s packet filter accepts ${other}'s ${address}`);
        }
      }
    }
  }
  return found;
}

describe('people\'s machines on Koala\'s mesh, joined to real Headscale under root\'s policy', () => {
  it('each person\'s machines see only each other and root, and accept nothing from another person\'s machines; root sees them all', async () => {
    const views = await meshViews(await meshWith());
    expect(crossings(views)).toEqual([]);
    expect(Object.fromEntries(Object.entries(views).map(([name, view]) => [name, view.peers]))).toEqual({
      A1: ['A2', 'ROOT'],
      A2: ['A1', 'ROOT'],
      B1: ['B2', 'ROOT'],
      B2: ['B1', 'ROOT'],
      ROOT: ['A1', 'A2', 'B1', 'B2'],
    });
    for (const name of ['A1', 'A2', 'B1', 'B2'] as const) {
      expect(views.ROOT.addresses.every((address) => accepts(views[name].acceptedFrom, address)), `${name} accepts root`).toBe(true);
    }
  }, 0);

  it('a policy that lets people reach each other is caught', async () => {
    const found = crossings(await meshViews(await meshWith(ALLOW_ALL)));
    expect(found).toEqual(expect.arrayContaining(['A1 lists B1 as a peer', 'B2 lists A2 as a peer']));
    expect(found.some((crossing) => crossing.startsWith('A1\'s packet filter accepts B1\'s'))).toBe(true);
  }, 0);
});
