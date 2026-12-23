import { describe, expect, it } from 'vitest';
import type { Command } from '@koala/provision';
import { fakeCommands } from '@koala/provision/testing';
import { ensureImageCaches, IMAGE_CACHES, imageCacheContainer, imageCacheMirrors, upstreamReachable } from './image-caches.js';

const nameIn = (command: Command): string => command.args?.at(-1) ?? '';

const dockerWith = (states: Readonly<Record<string, string | undefined>>, addresses: Readonly<Record<string, string>> = {}) => fakeCommands((command) => {
  const args = command.args ?? [];
  if (args[0] !== 'inspect') return {};
  if (args[2]?.includes('IPAddress')) return { stdout: `${addresses[nameIn(command)] ?? ''}\n` };
  const state = states[nameIn(command)];
  return state === undefined ? { code: 1, stderr: 'No such object' } : { stdout: `${state}\n` };
});

const docker = IMAGE_CACHES.find((cache) => cache.registry === 'docker.io')!;
const ghcr = IMAGE_CACHES.find((cache) => cache.registry === 'ghcr.io')!;
const everyRunning = Object.fromEntries(IMAGE_CACHES.map((cache) => [imageCacheContainer(cache.registry), 'running']));
const online = async (): Promise<string | undefined> => undefined;
const offline = async (): Promise<string | undefined> => 'network is unreachable';

describe('the image caches k3s pulls through', () => {
  it('are named by their registry, its dots made dashes', () => {
    expect(imageCacheContainer('registry.k8s.io')).toBe('koala-image-cache-registry-k8s-io');
  });

  it('are left alone, and nothing said of them, when they run', async () => {
    const commands = dockerWith(everyRunning);
    const said: string[] = [];
    await ensureImageCaches(commands, { line: (text) => { said.push(text); } }, online);
    expect(commands.ran.map((command) => command.args?.[0])).toEqual(IMAGE_CACHES.map(() => 'inspect'));
    expect(said).toEqual([]);
  });

  it('are started again when they are there but stopped, keeping what they hold', async () => {
    const commands = dockerWith({ ...everyRunning, [imageCacheContainer('docker.io')]: 'exited' });
    const said: string[] = [];
    await ensureImageCaches(commands, { line: (text) => { said.push(text); } }, online);
    expect(commands.ran.filter((command) => command.args?.[0] !== 'inspect').map((command) => command.args)).toEqual([['start', imageCacheContainer('docker.io')]]);
    expect(said).toEqual(['the image cache for docker.io runs, kept from run to run']);
  });

  it('are made when they are missing, each a pinned registry proxying its upstream on its own loopback port, with a volume of its own', async () => {
    const name = imageCacheContainer('ghcr.io');
    const commands = dockerWith({ ...everyRunning, [name]: undefined });
    await ensureImageCaches(commands, undefined, online);
    const made = commands.ran.filter((command) => command.args?.[0] === 'run');
    expect(made).toHaveLength(1);
    expect(made[0]?.args).toEqual(expect.arrayContaining(['--name', name, '--restart', 'unless-stopped', '-p', `127.0.0.1:${ghcr.port}:5000`, '-v', `${name}:/var/lib/registry`, '-e', `REGISTRY_PROXY_REMOTEURL=${ghcr.upstream}`]));
    expect(made[0]?.args?.at(-1)).toMatch(/^registry:[\d.]+@sha256:[0-9a-f]{64}$/);
  });

  it('run read-only from their existing volume when the upstream registry cannot be reached, saying why', async () => {
    const name = imageCacheContainer('ghcr.io');
    const commands = dockerWith({ ...everyRunning, [name]: undefined });
    const said: string[] = [];
    await ensureImageCaches(commands, { line: (text) => { said.push(text); } }, offline);
    const made = commands.ran.filter((command) => command.args?.[0] === 'run');
    expect(made).toHaveLength(1);
    expect(made[0]?.args).toEqual(expect.arrayContaining(['--name', name, '-v', `${name}:/var/lib/registry`, '--label', 'koala.image-cache.mode=offline', '-e', 'REGISTRY_STORAGE_MAINTENANCE_READONLY={"enabled":true}']));
    expect(made[0]?.args).not.toContain(`REGISTRY_PROXY_REMOTEURL=${ghcr.upstream}`);
    expect(said).toEqual([`cannot reach ${ghcr.upstream} (network is unreachable); serving the image cache for ghcr.io offline from what it already holds`]);
  });

  it('replace a stopped or restarting proxy container with an offline read-only one on the same volume when offline', async () => {
    const name = imageCacheContainer('docker.io');
    const commands = dockerWith({ ...everyRunning, [name]: 'restarting proxy' });
    const said: string[] = [];
    await ensureImageCaches(commands, { line: (text) => { said.push(text); } }, offline);
    expect(commands.ran.filter((command) => command.args?.[0] !== 'inspect').map((command) => command.args?.[0])).toEqual(['rm', 'run']);
    const made = commands.ran.find((command) => command.args?.[0] === 'run');
    expect(made?.args).toEqual(expect.arrayContaining(['-v', `${name}:/var/lib/registry`, '--label', 'koala.image-cache.mode=offline']));
    expect(said).toEqual([`cannot reach ${docker.upstream} (network is unreachable); serving the image cache for docker.io offline from what it already holds`]);
  });

  it('leave a running offline cache alone while offline, and switch it back to proxy mode on the same volume once online', async () => {
    const name = imageCacheContainer('docker.io');
    const stillOffline = dockerWith({ ...everyRunning, [name]: 'running offline' });
    await ensureImageCaches(stillOffline, undefined, offline);
    expect(stillOffline.ran.map((command) => command.args?.[0])).toEqual(IMAGE_CACHES.map(() => 'inspect'));

    const backOnline = dockerWith({ ...everyRunning, [name]: 'running offline' });
    const said: string[] = [];
    await ensureImageCaches(backOnline, { line: (text) => { said.push(text); } }, online);
    expect(backOnline.ran.filter((command) => command.args?.[0] !== 'inspect').map((command) => command.args?.[0])).toEqual(['rm', 'run']);
    const made = backOnline.ran.find((command) => command.args?.[0] === 'run');
    expect(made?.args).toEqual(expect.arrayContaining(['-v', `${name}:/var/lib/registry`, '--label', 'koala.image-cache.mode=proxy', '-e', `REGISTRY_PROXY_REMOTEURL=${docker.upstream}`]));
    expect(said).toEqual(['the image cache for docker.io runs, kept from run to run']);
  });

  it('are named to k3s as mirrors at each cache\'s address on Docker\'s network', async () => {
    const addresses = Object.fromEntries(IMAGE_CACHES.map((cache, index) => [imageCacheContainer(cache.registry), `172.17.0.${index + 2}`]));
    const mirrors = await imageCacheMirrors(dockerWith(everyRunning, addresses));
    expect(mirrors.startsWith('mirrors:\n')).toBe(true);
    expect(mirrors).toContain(`  "docker.io":\n    endpoint:\n      - "http://172.17.0.${IMAGE_CACHES.indexOf(docker) + 2}:5000"\n`);
    expect(mirrors.split('\n').filter((line) => line.startsWith('  "')).length).toBe(IMAGE_CACHES.length);
  });

  it('are refused as mirrors when one has no address on Docker\'s network, naming its registry', async () => {
    const addresses = Object.fromEntries(IMAGE_CACHES.filter((cache) => cache !== ghcr).map((cache) => [imageCacheContainer(cache.registry), '172.17.0.9']));
    await expect(imageCacheMirrors(dockerWith(everyRunning, addresses))).rejects.toThrow('the image cache for ghcr.io has no address on Docker\'s network');
  });

  it('probes an upstream registry on its default HTTPS or explicit port, returning undefined when reachable and the reason when not', async () => {
    const seen: Array<[string, number]> = [];
    expect(await upstreamReachable('https://registry-1.docker.io', async (host, port) => { seen.push([host, port]); })).toBeUndefined();
    expect(await upstreamReachable('http://127.0.0.1:5000', async (host, port) => { seen.push([host, port]); })).toBeUndefined();
    expect(seen).toEqual([['registry-1.docker.io', 443], ['127.0.0.1', 5000]]);
    expect(await upstreamReachable('https://ghcr.io', async () => { throw Object.assign(new Error('getaddrinfo EAI_AGAIN ghcr.io'), { code: 'EAI_AGAIN' }); })).toContain('EAI_AGAIN');
  });
});
