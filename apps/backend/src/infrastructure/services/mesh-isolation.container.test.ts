import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { BlockList, isIPv6 } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, inject, it } from 'vitest';
import { nodeStreams } from '@koala/engine-core/node-processes';
import { Hopeless, until } from '@koala/engine-core/until';
import { addressGiven, localCommands, onlineWith, processProvider, tailscaleAnswers, tailscaleNotices, waiting, untilFound, watchOf, type ProcessProvider, type TailscaledState, type TailscaleState } from '@koala/provision';
import { testDataDir } from '../../platform/testing/data-dir.js';
import type { MeshPlace } from '../testing/real-mesh.js';
import { HeadscaleService } from './HeadscaleService.js';

const commands = localCommands(process.env);
const mesh = inject('mesh');
const quiet = { line: () => undefined };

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

interface MeshNode {
  name: NodeName;
  socket: string;
  daemon: ProcessProvider;
}

async function headscaleApi<T>(place: MeshPlace, path: string, body: object): Promise<T> {
  const answer = await fetch(`${place.url}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${place.apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!answer.ok) throw new Error(`Headscale answered ${path} with ${answer.status}: ${await answer.text()}`);
  return await answer.json() as T;
}

async function rootKey(place: MeshPlace): Promise<string> {
  const { user } = await headscaleApi<{ user: { id: string } }>(place, '/api/v1/user', { name: 'platform-root' });
  const { preAuthKey } = await headscaleApi<{ preAuthKey: { key: string } }>(place, '/api/v1/preauthkey', {
    user: user.id, reusable: false, ephemeral: false, aclTags: ['tag:platform'], expiration: new Date(Date.now() + 10 * 60_000).toISOString(),
  });
  return preAuthKey.key;
}

const tailscale = async (node: MeshNode, args: readonly string[]): Promise<string> =>
  (await commands.run({ command: mesh.tailscale, args: [`--socket=${node.socket}`, ...args] }, quiet)).stdout;

const hostOf = (run: string, name: NodeName): string => `${name.toLowerCase()}-${run}`;

function tailscaled(prefix: string, name: string): { socket: string; daemon: ProcessProvider } {
  const folder = mkdtempSync(join(tmpdir(), prefix));
  const socket = join(folder, 'tailscaled.sock');
  const daemon = processProvider({ name, command: mesh.tailscaled, args: ['--no-logs-no-support', '--tun=userspace-networking',`--socket=${socket}`, `--statedir=${join(folder, 'state')}`, '--port=0'] });
  made.push(async () => {
    await daemon.remove?.({}, quiet);
    rmSync(folder, { recursive: true, force: true });
  });
  return { socket, daemon };
}

async function joined(place: MeshPlace, run: string, name: NodeName, key: string): Promise<MeshNode> {
  const { socket, daemon } = tailscaled(`koala-mesh-${run}-${name.toLowerCase()}-`, `${name}'s tailscaled`);
  await daemon.start({}, quiet);
  const node = { name, socket, daemon };
  await untilFound(`${name}'s tailscaled to listen`, async () => (existsSync(socket) ? true : waiting('its socket is not there yet')), () => daemon.ended({}, quiet));
  await tailscale(node, ['up', `--authkey=${key}`, `--hostname=${hostOf(run, name)}`, `--login-server=${place.url}`, '--accept-dns=false']);
  return node;
}

async function stopped(place: MeshPlace, nodes: MeshNode[]): Promise<string | undefined> {
  for (const node of nodes) {
    const ended = await node.daemon.ended({}, quiet);
    if (ended !== undefined) return ended;
  }
  const health = await fetch(`${place.url}/health`).catch((err: unknown) => err as Error);
  return health instanceof Response ? undefined : `Headscale at ${place.url} does not answer: ${health.message}`;
}

async function statusOf(node: MeshNode): Promise<Status> {
  return JSON.parse(await tailscale(node, ['status', '--json'])) as Status;
}

async function filterSourcesOf(node: MeshNode): Promise<string[]> {
  const netmap = JSON.parse(await tailscale(node, ['debug', 'netmap'])) as { PacketFilterRules?: Array<{ SrcIPs?: string[] }> | null };
  return (netmap.PacketFilterRules ?? []).flatMap((rule) => rule.SrcIPs ?? []);
}

async function online(place: MeshPlace, node: MeshNode, everyone: MeshNode[]): Promise<string[]> {
  return untilFound(`${node.name} on the mesh`, async () => {
    const status = await statusOf(node);
    const addresses = status.Self?.TailscaleIPs ?? [];
    return status.BackendState === 'Running' && addresses.length > 0 ? addresses : waiting(`its state is ${status.BackendState}`);
  }, () => stopped(place, everyone));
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

async function meshViews(place: MeshPlace): Promise<Record<NodeName, NodeView>> {
  const run = randomUUID().slice(0, 8);
  const headscale = new HeadscaleService('mesh-isolation', { headscaleUrl: place.url, headscaleApiKey: place.apiKey }, testDataDir());
  const people = { A: `person-a-${run}`, B: `person-b-${run}` };
  const nodes: Partial<Record<NodeName, MeshNode>> = {};
  const addresses: Partial<Record<NodeName, string[]>> = {};
  for (const name of ['A1', 'A2', 'B1', 'B2'] as const) {
    nodes[name] = await joined(place, run, name, (await headscale.createPreAuthKey(people[PERSON_OF[name]], { reusable: false })).key);
  }
  await Promise.all((['A1', 'A2', 'B1', 'B2'] as const).map(async (name) => { addresses[name] = await online(place, nodes[name]!, Object.values(nodes)); }));
  nodes.ROOT = await joined(place, run, 'ROOT', await rootKey(place));
  const everyone = Object.values(nodes);
  addresses.ROOT = await online(place, nodes.ROOT, everyone);

  const nameOfHost = new Map((Object.keys(nodes) as NodeName[]).map((name) => [hostOf(run, name), name]));
  const views: Partial<Record<NodeName, NodeView>> = {};
  await Promise.all((Object.keys(nodes) as NodeName[]).map(async (name) => {
    const peers = await untilFound(`${name}'s map of the mesh after root joined last`, async () => {
      const seen = Object.values((await statusOf(nodes[name]!)).Peer ?? {}).map((peer) => nameOfHost.get(peer.HostName) ?? peer.HostName as NodeName);
      return name === 'ROOT' || seen.includes('ROOT') ? seen : waiting(`it lists ${seen.join(', ') || 'no peers'} and not root yet`);
    }, () => stopped(place, everyone));
    views[name] = { addresses: addresses[name]!, peers: [...peers].sort(), acceptedFrom: await filterSourcesOf(nodes[name]!) };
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
    const views = await meshViews(mesh.rootPolicy);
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
  });

  it('a policy that lets people reach each other is caught', async () => {
    const found = crossings(await meshViews(mesh.allowAll));
    expect(found).toEqual(expect.arrayContaining(['A1 lists B1 as a peer', 'B2 lists A2 as a peer']));
    expect(found.some((crossing) => crossing.startsWith('A1\'s packet filter accepts B1\'s'))).toBe(true);
  });
});

describe('Tailscale\'s notices, from a real tailscaled joining real Headscale', () => {
  it('opens before tailscaled answers and again the moment it makes its socket, then hears it need a login, be given an address and come online', async () => {
    const place = mesh.rootPolicy;
    const run = randomUUID().slice(0, 8);
    const { socket, daemon } = tailscaled(`koala-notices-${run}-`, 'tailscaled');
    let started = false;
    const state = async (): Promise<TailscaledState> => {
      const ended = await daemon.ended({}, quiet);
      return ended ? { gone: ended } : { active: started };
    };
    const notices = () => tailscaleNotices((args, heard) => Promise.resolve(watchOf(nodeStreams.follow({ command: mesh.tailscale, args: [`--socket=${socket}`, ...args] }, heard))), { socket, state });
    const heard: TailscaleState[] = [];
    let unanswered = (): void => undefined;
    const silent = new Promise<void>((resolve) => { unanswered = resolve; });
    const answering = until('tailscaled to answer', notices(), (said) => {
      heard.push(said);
      if (!said.answering) unanswered();
      return tailscaleAnswers(said);
    });
    await silent;
    started = true;
    await daemon.start({}, quiet);
    await answering;
    expect(heard[0]).toMatchObject({ answering: false });
    expect(heard.at(-1)).toMatchObject({ answering: true });

    await expect(until('an address', notices(), addressGiven)).rejects.toThrow(new Hopeless('an address: Tailscale is NeedsLogin, so it will not join by itself; run the command from Machines again'));

    const backends: string[] = [];
    const given = until('an address after joining', notices(), (said) => {
      if (said.answering) backends.push(said.backend);
      const judged = addressGiven(said);
      return 'hopeless' in judged && said.answering && said.backend === 'NeedsLogin' ? { waiting: 'not joined yet' } : judged;
    });
    const { key } = await new HeadscaleService('mesh-notices', { headscaleUrl: place.url, headscaleApiKey: place.apiKey }, testDataDir()).createPreAuthKey(`notices-${run}`, { reusable: false });
    await commands.run({ command: mesh.tailscale, args: [`--socket=${socket}`, 'up', `--authkey=${key}`, `--hostname=notices-${run}`, `--login-server=${place.url}`, '--accept-dns=false'] }, quiet);
    const address = await given;
    expect(backends[0]).toBe('NeedsLogin');
    expect(address).toBe((await commands.run({ command: mesh.tailscale, args: [`--socket=${socket}`, 'ip', '-4'] }, quiet)).stdout.trim());
    await expect(until(`${place.url} to have this machine online`, notices(), onlineWith(place.url))).resolves.toBe(true);
  });
});
