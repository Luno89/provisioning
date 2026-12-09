import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { k3sAnswers, serviceStep, waiting, waitUntil, type CommandRunner, type Kubectl, type Progress, type Provider, type ServiceContext, type Step, type StepState, type WipeScope } from '@koala/provision';
import { throwawayLabel } from '@koala/provision/testing';
import { defineDependency, type DependencyStep } from '../dependency.js';
import type { WorldContext } from '../registry.js';
import { gone, readOr } from '../run.js';
import { ensureImageCaches, imageCacheMirrors } from './image-caches.js';

export const K3S_TITLE = 'k3s, its node, DNS and add-ons ready';

export const K3S_IMAGE = 'rancher/k3s:v1.36.4-k3s1@sha256:edad48e12bf81c3a09ac1c05c0c0ffaaa22145980b989d6fae84543a76b83657';

export const K3S_OWN_NAMESPACES = ['default', 'kube-node-lease', 'kube-public', 'kube-system'] as const;

export const K3S_OWN_ADDONS = ['ccm', 'coredns', 'local-storage', 'rolebindings', 'runtimes'] as const;

const ADDONS = 'jsonpath={range .items[*]}{.metadata.name}={.spec.checksum}{"\\n"}{end}';
const AVAILABLE = 'jsonpath={range .items[*]}{.metadata.name}={.status.conditions[?(@.type=="Available")].status}{"\\n"}{end}';

const pairs = (text: string): Array<[string, string]> => text.split('\n').filter(Boolean).map((line) => {
  const at = line.indexOf('=');
  return [line.slice(0, at), line.slice(at + 1)];
});

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function addOnsReady(kubectl: Kubectl): Promise<StepState> {
  try {
    const [account, listed, deployments] = await Promise.all([
      kubectl(['get', 'serviceaccount', 'default', '-n', 'default', '--ignore-not-found', '-o', 'name']),
      kubectl(['get', 'addons', '-n', 'kube-system', '-o', ADDONS]),
      kubectl(['get', 'deployments', '-n', 'kube-system', '-o', AVAILABLE]),
    ]);
    if (!account.trim()) return { done: false, why: 'it has made no default service account yet' };
    const addons = pairs(listed);
    const missing = K3S_OWN_ADDONS.filter((name) => !addons.some(([addon]) => addon === name));
    const unapplied = addons.filter(([, checksum]) => !checksum).map(([name]) => name);
    if (missing.length > 0 || unapplied.length > 0) return { done: false, why: `its own add-ons are not all applied yet: ${[...missing, ...unapplied].join(', ')}` };
    const unavailable = pairs(deployments).filter(([, available]) => available !== 'True').map(([name]) => name);
    if (unavailable.length > 0) return { done: false, why: `${unavailable.join(', ')} in kube-system not available yet` };
    return { done: true };
  } catch (err) {
    return { done: false, why: `its API refuses kubectl while it starts: ${messageOf(err)}` };
  }
}

export function k3sReady(kubectl: Kubectl, since: () => number | Promise<number> = () => 0): () => Promise<StepState> {
  const node = k3sAnswers(kubectl, since);
  return async () => {
    const [answered, addOns] = await Promise.all([node(), addOnsReady(kubectl)]);
    return answered.done ? addOns : answered;
  };
}

const isOwn = (name: string): boolean => (K3S_OWN_NAMESPACES as readonly string[]).includes(name);

const namespacesOn = async (kubectl: Kubectl): Promise<string[]> => (await kubectl(['get', 'namespaces', '-o', 'jsonpath={.items[*].metadata.name}'])).split(' ').filter(Boolean);

interface Volumes { items: { metadata: { name: string }; spec: { claimRef?: { namespace?: string } } }[] }

const volumesClaimedIn = async (kubectl: Kubectl, namespaces: readonly string[]): Promise<string[]> =>
  (JSON.parse(await kubectl(['get', 'persistentvolumes', '-o', 'json'])) as Volumes).items.filter((volume) => namespaces.includes(volume.spec.claimRef?.namespace ?? '')).map((volume) => volume.metadata.name);

export type Ended<Context> = (ctx: Context, progress: Progress) => Promise<string | undefined>;

export function k3sWipe<Context extends ServiceContext>(kubectlIn: (ctx: Context) => Kubectl, ended: Ended<Context>): (ctx: Context, progress: Progress, scope: WipeScope) => Promise<void> {
  return async (ctx, progress, scope) => {
    if (scope.mark === '') throw new Error('a wipe scoped by an empty stamp would remove every namespace; name the stamp, or no scope to wipe everything');
    const kubectl = kubectlIn(ctx);
    const removed = (await namespacesOn(kubectl)).filter((name) => !isOwn(name) && (scope.mark === undefined || name.startsWith(scope.mark)));
    const which = scope.mark === undefined ? 'every namespace but k3s\'s own' : `the namespaces stamped ${scope.mark}`;
    if (removed.length === 0) {
      progress.line(`${which}: none to remove`);
      return;
    }
    const running = new Set((await kubectl(['get', 'pods', '--all-namespaces', '-o', 'jsonpath={.items[*].metadata.namespace}'])).split(' '));
    for (const namespace of removed.filter((name) => running.has(name))) await kubectl(['delete', 'pods', '--all', '-n', namespace, '--grace-period=0', '--force', '--ignore-not-found', '--wait=false']);
    await kubectl(['delete', 'namespace', ...removed, '--ignore-not-found', '--wait=false']);
    await waitUntil(`${removed.join(', ')} to be gone`, async () => {
      const left = (await namespacesOn(kubectl)).filter((name) => removed.includes(name));
      return left.length === 0 ? true : waiting(`still there: ${left.join(', ')}`);
    }, () => ended(ctx, progress), ctx.wait);
    const kept = await volumesClaimedIn(kubectl, removed);
    if (kept.length > 0) {
      await kubectl(['delete', 'persistentvolume', ...kept, '--ignore-not-found', '--wait=false']);
      await waitUntil(`the volumes ${removed.join(', ')} held to be gone`, async () => {
        const held = await volumesClaimedIn(kubectl, removed);
        return held.length === 0 ? true : waiting(`still there: ${held.map((volume) => `persistentvolume/${volume}`).join(', ')}`);
      }, () => ended(ctx, progress), ctx.wait);
    }
    progress.line(`removed ${which}: ${removed.join(', ')}`);
  };
}

export type K3sStep<Context> = Step<Context> & Required<Pick<Step<Context>, 'check' | 'apply' | 'wipe'>>;

export interface K3sProvider<Context> extends Provider<Context> {
  startedAt(ctx: Context): Promise<number>;
}

const SECOND_MS = 1000;

const toTheSecond = (ms: number): number => Math.floor(ms / SECOND_MS) * SECOND_MS;

export function k3sServiceStep<Context extends ServiceContext>(provider: K3sProvider<Context>, kubectlIn: (ctx: Context) => Kubectl): K3sStep<Context> {
  const step = serviceStep<Context>({ id: 'k3s', title: K3S_TITLE, provider, answers: (ctx) => k3sReady(kubectlIn(ctx), async () => toTheSecond(await provider.startedAt(ctx)))() });
  return { ...step, check: step.check!, apply: step.apply, wipe: k3sWipe(kubectlIn, (ctx, progress) => provider.ended(ctx, progress)) };
}

export interface K3sOnRoot {
  script: string;
  cluster: string;
}

export const k3sUnitOf = (cluster: string): string => `k3s-${cluster}.service`;

const SYSTEMCTL_ANSWERS = [0, 1, 2, 3, 4];

const UNIX_STAMP = /^@(\d+)$/;

export function k3sThroughClusterSh<Context extends ServiceContext & { commands: CommandRunner }>(root: K3sOnRoot): K3sProvider<Context> {
  const unit = k3sUnitOf(root.cluster);
  const activeState = async (ctx: Context): Promise<string> => (await ctx.commands.run({ command: 'systemctl', args: ['show', unit, '--property=ActiveState', '--value'] }, quiet)).stdout.trim();
  return {
    async running(ctx) {
      const state = (await ctx.commands.run({ command: 'systemctl', args: ['is-active', unit], accept: SYSTEMCTL_ANSWERS }, quiet)).stdout.trim();
      return state === 'active' ? { done: true } : { done: false, why: `${unit} is ${state}` };
    },
    async start(ctx, progress) {
      await ctx.commands.run({ command: 'bash', args: [root.script, 'create', root.cluster] }, progress);
    },
    async startedAt(ctx) {
      const said = (await ctx.commands.run({ command: 'systemctl', args: ['show', unit, '--property=InactiveExitTimestamp', '--value', '--timestamp=unix'] }, quiet)).stdout.trim();
      const seconds = UNIX_STAMP.exec(said)?.[1];
      if (seconds === undefined) throw new Error(`${unit} says no time it started: systemd answered "${said}"`);
      return Number(seconds) * SECOND_MS;
    },
    async ended(ctx) {
      return await activeState(ctx) === 'failed' ? `${unit} failed: journalctl -u ${unit} says why` : undefined;
    },
  };
}

export type K3sPlace = { image: string; name: string; folder: string; port: string };

const PLACE_KEYS = ['image', 'name', 'folder', 'port'] as const;

export function k3sPlaceOf(place: Readonly<Record<string, string>>): K3sPlace {
  const missing = PLACE_KEYS.filter((key) => place[key] === undefined);
  if (missing.length > 0) throw new Error(`k3s in a container is placed by its image, name, folder and port; ${JSON.stringify(place)} lacks ${missing.join(', ')}`);
  const { image, name, folder, port } = place as K3sPlace;
  return { image, name, folder, port };
}

export const K3S_FOLDER_LABEL = 'koala.k3s-folder';

const quiet: Progress = { line: () => undefined };

const LOG_LINES = 20;
const LAST_SAID = 3;

const SERVER = 'mount --make-rshared / && exec /bin/k3s server --disable=traefik,servicelb,metrics-server --tls-san 127.0.0.1';

const docker = (commands: CommandRunner, args: readonly string[], options: { accept?: number[]; progress?: Progress } = {}) =>
  commands.run({ command: 'docker', args, ...(options.accept ? { accept: options.accept } : {}) }, options.progress ?? quiet);

export const KUBECTL = resolve(import.meta.dirname, '..', '..', '..', '..', 'bin', 'kubectl');

const kubeconfigAt = (place: K3sPlace): string => join(place.folder, 'kubeconfig.yaml');

const K3S_SERVER = 'https://127.0.0.1:6443';

const WRITTEN_IN_FULL = [`server: ${K3S_SERVER}`, 'certificate-authority-data:', 'client-certificate-data:', 'client-key-data:'];

export async function k3sKubeconfig(place: K3sPlace, commands: CommandRunner): Promise<string> {
  const at = kubeconfigAt(place);
  const kept = await readOr(() => readFile(at, 'utf8'), gone);
  if (kept !== undefined) return kept;
  const copied = join(place.folder, `k3s-${randomUUID()}.yaml`);
  await docker(commands, ['cp', `${place.name}:/etc/rancher/k3s/k3s.yaml`, copied]);
  const written = await readFile(copied, 'utf8');
  await rm(copied, { force: true });
  if (!WRITTEN_IN_FULL.every((line) => written.includes(line))) throw new Error(`k3s has not finished writing its kubeconfig in ${place.name} yet`);
  const kubeconfig = written.replace(K3S_SERVER, `https://127.0.0.1:${place.port}`);
  const writing = `${at}.${randomUUID()}`;
  await writeFile(writing, kubeconfig, { mode: 0o600 });
  await rename(writing, at);
  return kubeconfig;
}

export const k3sKubectl = (place: K3sPlace, commands: CommandRunner): Kubectl => async (args) => {
  await k3sKubeconfig(place, commands);
  return (await commands.run({ command: KUBECTL, args: ['--kubeconfig', kubeconfigAt(place), ...args] }, quiet)).stdout;
};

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
      if (await stateOf(place, ctx.commands)) {
        await docker(ctx.commands, ['start', place.name], { progress });
        return;
      }
      await docker(ctx.commands, ['run', '-d', '--name', place.name, '--label', `${K3S_FOLDER_LABEL}=${place.folder}`, ...throwawayLabel(), '--privileged', '-p', `127.0.0.1:${place.port}:6443`, '-v', `${registries}:/etc/rancher/k3s/registries.yaml:ro`, '--entrypoint', '/bin/sh', place.image, '-c', SERVER], { progress });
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
      const made = await madeFor(place, ctx.commands);
      for (const name of made) await docker(ctx.commands, ['rm', '--force', '--volumes', name]);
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

export const k3s = defineDependency<K3sPlace>({ id: K3S_DESCRIPTION, module: '@koala/environments/k3s', title: K3S_TITLE, placeOf: k3sPlaceOf, step: k3sContainerStep });
