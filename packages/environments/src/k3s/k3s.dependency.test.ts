import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { request } from 'node:https';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localCommands, removeSteps, runSteps } from '@koala/provision';
import { memoryReporter, stepFailureOf, THIS_CHECKOUT } from '@koala/provision/testing';
import type { WorldContext } from '../registry.js';
import { dependencyContract } from '../../testing/dependency-contract.js';
import { scratch } from '../../testing/scratch.js';
import { testK3sPlace } from '../../testing/k3s.js';
import { IMAGE_CACHES, imageCacheContainer } from './image-caches.js';
import { K3S_OWN_NAMESPACES } from './k3s.js';
import { k3s, K3S_IN_RAM, k3sContainerPid, k3sKubeconfig, k3sKubectl, type K3sPlace } from '../../testing/k3s-container.js';

const commands = localCommands(process.env);
const ctx: WorldContext = { commands };
const { started, folder } = scratch('koala-k3s-', ctx);
const quiet = { line: () => undefined };

const mountsIn = async (name: string): Promise<Map<string, { type: string; options: string[] }>> => {
  const said = (await commands.run({ command: 'docker', args: ['exec', name, 'cat', '/proc/mounts'] }, quiet)).stdout;
  return new Map(said.split('\n').map((line) => line.split(' ')).flatMap(([, at, type, options]) => (at && type && options ? [[at, { type, options: options.split(',') }] as const] : [])));
};

const volumesOf = async (name: string): Promise<string[]> =>
  (await commands.run({ command: 'docker', args: ['inspect', '-f', '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}} {{end}}{{end}}', name] }, quiet)).stdout.split(' ').map((one) => one.trim()).filter(Boolean);

const kubectl = (place: K3sPlace, args: readonly string[]): Promise<string> => k3sKubectl(place, commands)(args);

const namespaces = async (place: K3sPlace): Promise<string[]> =>
  (await kubectl(place, ['get', 'namespaces', '-o', 'jsonpath={.items[*].metadata.name}'])).split(' ').filter(Boolean).sort();

const stateOf = async (name: string): Promise<string | undefined> => {
  const found = await commands.run({ command: 'docker', args: ['inspect', '-f', '{{.State.Status}}', name], accept: [0, 1] }, { line: () => undefined });
  return found.code === 0 ? found.stdout.trim() : undefined;
};

async function stepFor(image?: string) {
  const place = await testK3sPlace(join(await folder(), 'k3s'), ...(image ? [image] : []));
  const step = k3s.step(place);
  started.push(step);
  return { place, step };
}

const field = (kubeconfig: string, key: string): Buffer => Buffer.from(new RegExp(`${key}: (\\S+)`).exec(kubeconfig)![1]!, 'base64');

const readyz = (kubeconfig: string): Promise<string> => new Promise((done, failed) => {
  const server = new URL(/server: (\S+)/.exec(kubeconfig)![1]!);
  const asked = request({ host: server.hostname, port: server.port, path: '/readyz', ca: field(kubeconfig, 'certificate-authority-data'), cert: field(kubeconfig, 'client-certificate-data'), key: field(kubeconfig, 'client-key-data') }, (answer) => {
    let body = '';
    answer.setEncoding('utf8');
    answer.on('data', (chunk: string) => { body += chunk; });
    answer.on('end', () => done(body));
  });
  asked.once('error', failed);
  asked.end();
});

dependencyContract(k3s, {
  ctx,
  place: async (lives) => testK3sPlace(join(await folder(lives), 'k3s')),
  own: K3S_OWN_NAMESPACES,
  stamped: { mark: 'k0000aaaa', names: ['k0000aaaa-one', 'k0000aaaa-two', 'k1111bbbb-other', 'koala'] },
  emptyMarkRefused: 'a wipe scoped by an empty stamp would remove every namespace; name the stamp, or no scope to wipe everything',
  write: async (place, names) => {
    for (const name of names) await kubectl(place, ['create', 'namespace', name]);
  },
  names: namespaces,
  usable: async (place) => {
    const name = `usable-${randomUUID().slice(0, 8)}`;
    await kubectl(place, ['create', 'configmap', name, '-n', 'default', `--from-literal=written=${name}`]);
    expect(await kubectl(place, ['get', 'configmap', name, '-n', 'default', '-o', 'jsonpath={.data.written}'])).toBe(name);
  },
  pid: (place) => k3sContainerPid(place, commands),
  ports: (place) => [Number(place.port)],
  left: (place) => existsSync(place.folder),
});

describe('k3s run in a container for a test layer, by the step root\'s k3s is checked and wiped with', () => {
  it('gives a kubeconfig that reaches its API from this computer on the port its place names', async () => {
    const { place, step } = await stepFor();
    await runSteps([step], ctx, memoryReporter());
    const kubeconfig = await k3sKubeconfig(place, commands);
    expect(kubeconfig).toContain(`server: https://127.0.0.1:${place.port}`);
    expect(await readyz(kubeconfig)).toBe('ok');
  });

  it('has applied k3s\'s own add-ons and made its default account by the time it is ready, so a test can use storage and DNS at once', async () => {
    const { place, step } = await stepFor();
    await runSteps([step], ctx, memoryReporter());
    expect((await kubectl(place, ['get', 'deployments', '-n', 'kube-system', '-o', 'jsonpath={range .items[*]}{.metadata.name}={.status.conditions[?(@.type=="Available")].status} {end}'])).trim().split(' ').sort()).toEqual(['coredns=True', 'local-path-provisioner=True']);
    expect((await kubectl(place, ['get', 'serviceaccount', 'default', '-n', 'default', '-o', 'name'])).trim()).toBe('serviceaccount/default');
  });

  it('keeps everything k3s writes in RAM, each of its folders on tmpfs of the size it names, so Docker makes no volume for it and none is left once it is removed', async () => {
    const { place, step } = await stepFor();
    await runSteps([step], ctx, memoryReporter());
    const mounts = await mountsIn(place.name);
    expect(K3S_IN_RAM.map(({ path }) => path).sort()).toEqual(['/var/lib/cni', '/var/lib/kubelet', '/var/lib/rancher/k3s', '/var/log']);
    for (const { path, bytes } of K3S_IN_RAM) {
      expect(mounts.get(path)?.type, path).toBe('tmpfs');
      expect(mounts.get(path)?.options, path).toContain(`size=${bytes / 1024}k`);
    }
    expect(await volumesOf(place.name)).toEqual([]);
    await removeSteps([step], ctx, memoryReporter());
    expect(await stateOf(place.name)).toBeUndefined();
  });

  it('pulls through the image caches this computer keeps, and keeps them running when it is removed, for the next run', async () => {
    const { step } = await stepFor();
    await runSteps([step], ctx, memoryReporter());
    for (const cache of IMAGE_CACHES) expect(await stateOf(imageCacheContainer(cache.registry))).toBe('running');
    await removeSteps([step], ctx, memoryReporter());
    for (const cache of IMAGE_CACHES) expect(await stateOf(imageCacheContainer(cache.registry))).toBe('running');
  });

  it('fails at once when k3s cannot start in its container, saying how it ended', async () => {
    const { step } = await stepFor('alpine:3.20');
    const failure = await stepFailureOf(runSteps([step], ctx, memoryReporter()));
    expect(failure.stepId).toBe('k3s');
    expect(failure.why).toMatch(/^k3s's container koala-k3s-[0-9a-f]{8} \(k3s-container\): k3s exited with \d+/);
  });

  it('carries the labels the sweep of gone runs finds a throwaway container by, naming the process and checkout that made it', async () => {
    const { place, step } = await stepFor('alpine:3.20');
    await stepFailureOf(runSteps([step], ctx, memoryReporter()));
    const labels = (await commands.run({ command: 'docker', args: ['inspect', '-f', '{{index .Config.Labels "koala.throwaway-of"}} {{index .Config.Labels "koala.throwaway-checkout"}}', place.name] }, { line: () => undefined })).stdout.trim();
    expect(labels).toBe(`${process.pid} ${THIS_CHECKOUT}`);
  });

  it('removes only the container made for its own folder, leaving another place\'s alone', async () => {
    const one = await stepFor('alpine:3.20');
    const other = await stepFor('alpine:3.20');
    await stepFailureOf(runSteps([one.step], ctx, memoryReporter()));
    await stepFailureOf(runSteps([other.step], ctx, memoryReporter()));
    await one.step.remove!(ctx, { line: () => undefined });
    expect(await stateOf(one.place.name)).toBeUndefined();
    expect(existsSync(one.place.folder)).toBe(false);
    expect(await stateOf(other.place.name)).toBe('exited');
  });
});
