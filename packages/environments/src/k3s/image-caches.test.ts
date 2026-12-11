import { describe, expect, it } from 'vitest';
import type { Command } from '@koala/provision';
import { fakeCommands } from '@koala/provision/testing';
import { ensureImageCaches, IMAGE_CACHES, imageCacheContainer, imageCacheMirrors } from './image-caches.js';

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

describe('the image caches k3s pulls through', () => {
  it('are named by their registry, its dots made dashes', () => {
    expect(imageCacheContainer('registry.k8s.io')).toBe('koala-image-cache-registry-k8s-io');
  });

  it('are left alone, and nothing said of them, when they run', async () => {
    const commands = dockerWith(everyRunning);
    const said: string[] = [];
    await ensureImageCaches(commands, { line: (text) => { said.push(text); } });
    expect(commands.ran.map((command) => command.args?.[0])).toEqual(IMAGE_CACHES.map(() => 'inspect'));
    expect(said).toEqual([]);
  });

  it('are started again when they are there but stopped, keeping what they hold', async () => {
    const commands = dockerWith({ ...everyRunning, [imageCacheContainer('docker.io')]: 'exited' });
    const said: string[] = [];
    await ensureImageCaches(commands, { line: (text) => { said.push(text); } });
    expect(commands.ran.filter((command) => command.args?.[0] !== 'inspect').map((command) => command.args)).toEqual([['start', imageCacheContainer('docker.io')]]);
    expect(said).toEqual(['the image cache for docker.io runs, kept from run to run']);
  });

  it('are made when they are missing, each a pinned registry proxying its upstream on its own loopback port, with a volume of its own', async () => {
    const name = imageCacheContainer('ghcr.io');
    const commands = dockerWith({ ...everyRunning, [name]: undefined });
    await ensureImageCaches(commands);
    const made = commands.ran.filter((command) => command.args?.[0] === 'run');
    expect(made).toHaveLength(1);
    expect(made[0]?.args).toEqual(expect.arrayContaining(['--name', name, '--restart', 'unless-stopped', '-p', `127.0.0.1:${ghcr.port}:5000`, '-v', `${name}:/var/lib/registry`, '-e', `REGISTRY_PROXY_REMOTEURL=${ghcr.upstream}`]));
    expect(made[0]?.args?.at(-1)).toMatch(/^registry:[\d.]+@sha256:[0-9a-f]{64}$/);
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
});
