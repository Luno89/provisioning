import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { nodeRunner } from '@koala/engine-core/node-processes';
import { composeStep, kube, KUBE_TOOLS, kubectlAt, runSteps, type CommandRunner, type ComposeProject, type Kubectl, type Progress, type Provider, type Reporter } from '@koala/provision';
import { containersOn, throwawayLabels } from '@koala/provision/testing';
import { defineDependency, type DependencyStep } from '../src/dependency.js';
import type { WorldContext } from '../src/registry.js';
import { gone, readOr } from '../src/run.js';
import { ensureImageCaches, imageCacheMirrors } from '../src/k3s/image-caches.js';
import { K3S_TITLE, k3sServiceStep, type K3sProvider } from '../src/k3s/k3s.js';

const quiet: Progress = { line: () => undefined };

export type K3sPlace = { image: string; name: string; folder: string; port: string };

const PLACE_KEYS = ['image', 'name', 'folder', 'port'] as const;

export function k3sPlaceOf(place: Readonly<Record<string, string>>): K3sPlace {
  const missing = PLACE_KEYS.filter((key) => place[key] === undefined);
  if (missing.length > 0) throw new Error(`k3s in a container is placed by its image, name, folder and port; ${JSON.stringify(place)} lacks ${missing.join(', ')}`);
  const { image, name, folder, port } = place as K3sPlace;
  return { image, name, folder, port };
}

export const K3S_FOLDER_LABEL = 'koala.k3s-folder';

const GIB = 1024 ** 3;

export const K3S_IN_RAM: ReadonlyArray<{ path: string; bytes: number }> = [
  { path: '/var/lib/rancher/k3s', bytes: 12 * GIB },
  { path: '/var/lib/kubelet', bytes: 12 * GIB },
  { path: '/var/lib/cni', bytes: GIB / 16 },
  { path: '/var/log', bytes: GIB },
];

const LOG_LINES = 20;
const LAST_SAID = 3;

const SERVER = 'mount --make-rshared / && exec /bin/k3s server --disable=traefik,servicelb,metrics-server --tls-san 127.0.0.1';

const docker = (commands: CommandRunner, args: readonly string[], options: { accept?: number[]; progress?: Progress } = {}) =>
  commands.run({ command: 'docker', args, ...(options.accept ? { accept: options.accept } : {}) }, options.progress ?? quiet);

const kubeconfigAt = (place: K3sPlace): string => join(place.folder, 'kubeconfig.yaml');

const K3S_SERVER = 'https://127.0.0.1:6443';

const PEM_FIELDS = ['certificate-authority-data', 'client-certificate-data', 'client-key-data'] as const;

const wholePem = (text: string, field: string): boolean => {
  const value = new RegExp(`^\\s*${field}: (\\S+)$`, 'm').exec(text)?.[1];
  if (value === undefined) return false;
  const pem = Buffer.from(value, 'base64').toString('utf8');
  const begin = /^-----BEGIN ([A-Z ]+)-----\n/.exec(pem);
  return begin !== null && pem.trimEnd().endsWith(`-----END ${begin[1]}-----`);
};

const writtenInFull = (text: string): boolean => text.includes(`server: ${K3S_SERVER}`) && PEM_FIELDS.every((field) => wholePem(text, field));

export async function k3sKubeconfig(place: K3sPlace, commands: CommandRunner): Promise<string> {
  const at = kubeconfigAt(place);
  const kept = await readOr(() => readFile(at, 'utf8'), gone);
  if (kept !== undefined) return kept;
  const copied = join(place.folder, `k3s-${randomUUID()}.yaml`);
  await docker(commands, ['cp', `${place.name}:/etc/rancher/k3s/k3s.yaml`, copied]);
  const written = await readFile(copied, 'utf8');
  await rm(copied, { force: true });
  if (!writtenInFull(written)) throw new Error(`k3s has not finished writing its kubeconfig in ${place.name} yet`);
  const kubeconfig = written.replace(K3S_SERVER, `https://127.0.0.1:${place.port}`);
  const writing = `${at}.${randomUUID()}`;
  await writeFile(writing, kubeconfig, { mode: 0o600 });
  await rename(writing, at);
  return kubeconfig;
}

const kubeHere = kube({ processes: nodeRunner, streams: nodeRunner, tools: KUBE_TOOLS });

export const k3sKubectl = (place: K3sPlace, commands: CommandRunner): Kubectl => {
  const kubectl = kubectlAt(kubeHere, { clusterId: place.name, kubeconfig: kubeconfigAt(place) });
  return async (args) => {
    await k3sKubeconfig(place, commands);
    return kubectl(args);
  };
};

export interface K3sRoom { path: string; bytes: number; used: number }

export async function k3sRoomInRam(place: K3sPlace, commands: CommandRunner): Promise<K3sRoom[]> {
  const said = (await docker(commands, ['exec', place.name, 'df', '-P', '-k', ...K3S_IN_RAM.map(({ path }) => path)])).stdout;
  const rows = new Map(said.split('\n').slice(1).map((line) => line.trim().split(/\s+/)).flatMap(([, blocks, used, , , at]) =>
    (at && blocks && used ? [[at, { bytes: Number(blocks) * 1024, used: Number(used) * 1024 }] as const] : [])));
  return K3S_IN_RAM.map(({ path }) => {
    const row = rows.get(path);
    if (!row) throw new Error(`df in k3s's container ${place.name} says nothing of ${path}: ${said.trim()}`);
    return { path, ...row };
  });
}

async function stateOf(place: K3sPlace, commands: CommandRunner): Promise<{ state: string; code: string; pid: string } | undefined> {
  const found = await docker(commands, ['inspect', '-f', '{{.State.Status}} {{.State.ExitCode}} {{.State.Pid}}', place.name], { accept: [0, 1] });
  if (found.code !== 0) return undefined;
  const [state = '', code = '', pid = ''] = found.stdout.trim().split(' ');
  return { state, code, pid };
}

export async function k3sContainerPid(place: K3sPlace, commands: CommandRunner): Promise<number | undefined> {
  const state = await stateOf(place, commands);
  const pid = Number(state?.pid);
  return state?.state === 'running' && Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

const COMPOSE: ComposeProject['program'] = [resolve(import.meta.dirname, '..', '..', '..', 'bin', 'docker-compose')];

const composeFileOf = (place: K3sPlace): string => join(place.folder, 'k3s-compose.json');

const composeOf = (place: K3sPlace): ComposeProject => ({ program: COMPOSE, files: [composeFileOf(place)], project: place.name });

const composedK3s = (place: K3sPlace, registries: string) => ({
  services: {
    k3s: {
      image: place.image,
      container_name: place.name,
      privileged: true,
      network_mode: 'bridge',
      labels: { [K3S_FOLDER_LABEL]: place.folder, ...throwawayLabels() },
      ports: [`127.0.0.1:${place.port}:6443`],
      volumes: [`${registries}:/etc/rancher/k3s/registries.yaml:ro`],
      tmpfs: K3S_IN_RAM.map(({ path, bytes }) => `${path}:rw,exec,suid,dev,size=${bytes}`),
      entrypoint: ['/bin/sh', '-c', SERVER],
    },
  },
});

const linesTo = (progress: Progress): Reporter => ({
  started: () => undefined,
  alreadyDone: () => undefined,
  line: (_step, text) => progress.line(text),
  done: () => undefined,
  failed: () => undefined,
});

const madeFor = async (place: K3sPlace, commands: CommandRunner): Promise<string[]> =>
  (await docker(commands, ['ps', '-a', '--filter', `label=${K3S_FOLDER_LABEL}=${place.folder}`, '--format', '{{.Names}}'])).stdout.split('\n').filter(Boolean);

export function k3sContainer(place: K3sPlace): K3sProvider<WorldContext> & Required<Pick<Provider<WorldContext>, 'remove'>> {
  return {
    async startedAt(ctx) {
      const said = (await docker(ctx.commands, ['inspect', '-f', '{{.State.StartedAt}}', place.name])).stdout.trim();
      const at = Date.parse(said);
      if (Number.isNaN(at)) throw new Error(`k3s's container ${place.name} says no time it started: docker answered "${said}"`);
      return at;
    },
    async running(ctx) {
      const state = await stateOf(place, ctx.commands);
      if (!state) return { done: false, why: `k3s's container ${place.name} is not there` };
      return state.state === 'running' ? { done: true } : { done: false, why: `k3s's container ${place.name} is ${state.state}` };
    },
    async start(ctx, progress) {
      await mkdir(place.folder, { recursive: true });
      await ensureImageCaches(ctx.commands, progress);
      const registries = join(place.folder, 'registries.yaml');
      await writeFile(registries, await imageCacheMirrors(ctx.commands), { mode: 0o644 });
      const compose = composeOf(place);
      await writeFile(composeFileOf(place), JSON.stringify(composedK3s(place, registries)), { mode: 0o644 });
      await runSteps([composeStep({ id: 'k3s-container', title: `k3s's container ${place.name}`, compose, answers: async () => ({ done: true }) })], ctx, linesTo(progress));
    },
    async ended(ctx, progress) {
      const state = await stateOf(place, ctx.commands);
      if (!state) return `k3s's container ${place.name} is gone`;
      if (state.state !== 'exited' && state.state !== 'dead') return undefined;
      const said: string[] = [];
      await docker(ctx.commands, ['logs', '--tail', String(LOG_LINES), place.name], { progress: { line: (line) => { said.push(line); progress.line(line); } } });
      return `k3s's container ${place.name} exited with ${state.code}${said.length > 0 ? `: ${said.slice(-LAST_SAID).join(' | ')}` : ''}`;
    },
    async remove(ctx, progress) {
      const containers = containersOn(ctx.commands, quiet);
      const made = await madeFor(place, ctx.commands);
      for (const name of made) await containers.remove(name);
      await containers.removeProject(place.name);
      await rm(place.folder, { recursive: true, force: true });
      progress.line(made.length > 0 ? `removed k3s's container ${made.join(', ')} and ${place.folder}; the image caches are kept for the next run` : `no k3s container was made for ${place.folder}; removed the folder`);
    },
  };
}

export function k3sContainerStep(place: K3sPlace): DependencyStep {
  const container = k3sContainer(place);
  return { ...k3sServiceStep<WorldContext>(container, (ctx) => k3sKubectl(place, ctx.commands)), remove: (ctx, progress) => container.remove(ctx, progress) };
}

export const K3S_DESCRIPTION = 'k3s';

export const k3s = defineDependency<K3sPlace>({ id: K3S_DESCRIPTION, module: '@koala/environments/testing', title: K3S_TITLE, placeOf: k3sPlaceOf, step: k3sContainerStep });
