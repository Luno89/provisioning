import { join, resolve } from 'node:path';
import type { CommandRunner } from '../src/commands.js';
import type { Progress } from '../src/steps.js';
import { noteContainerEndpoint } from './container-endpoints.js';

const LABEL = 'koala.throwaway-of';
const CHECKOUT_LABEL = 'koala.throwaway-checkout';
const PROJECT_LABEL = 'com.docker.compose.project';
export const THIS_CHECKOUT = resolve(import.meta.dirname, '../../..');
export const COMPOSE = join(THIS_CHECKOUT, 'bin/docker-compose');

export interface ThrowawayOrphan { name: string; pid: number; checkout: string }

const orphansIn = (listed: string, running: (pid: number) => boolean): ThrowawayOrphan[] =>
  listed.split('\n').map((line) => line.trim().split(' ')).flatMap(([name, pid, checkout]) => (name && pid && checkout && !running(Number(pid)) ? [{ name, pid: Number(pid), checkout }] : []));

export interface OrphanProject { project: string; containers: string[]; pid: number; checkout: string }

const projectsIn = (listed: string, alive: (pid: number) => boolean): OrphanProject[] => {
  const of = new Map<string, OrphanProject>();
  for (const line of listed.split('\n')) {
    const [name, project, pid, checkout] = line.trim().split(' ');
    if (!name || !project || !pid || !checkout || alive(Number(pid))) continue;
    const found = of.get(project) ?? { project, containers: [], pid: Number(pid), checkout };
    found.containers.push(name);
    of.set(project, found);
  }
  return [...of.values()];
};

export const throwawayLabels = (pid: number = process.pid, checkout: string = THIS_CHECKOUT): Record<string, string> => ({ [LABEL]: String(pid), [CHECKOUT_LABEL]: checkout });

export const throwawayLabel = (pid: number = process.pid, checkout: string = THIS_CHECKOUT): string[] => Object.entries(throwawayLabels(pid, checkout)).flatMap(([key, value]) => ['--label', `${key}=${value}`]);

export interface ContainerStatus {
  state: string;
  code: string;
}

export interface InsideOptions {
  user?: string;
  input?: string;
  env?: Readonly<Record<string, string>>;
}

export interface Containers {
  status(name: string): Promise<ContainerStatus | undefined>;
  addressOf(name: string): Promise<string>;
  addressOn(name: string, network: string): Promise<string>;
  idOf(name: string): Promise<string>;
  run(name: string, args: readonly string[]): Promise<void>;
  runToEnd(args: readonly string[]): Promise<string>;
  start(name: string): Promise<void>;
  stop(name: string): Promise<void>;
  restart(name: string): Promise<void>;
  remove(name: string): Promise<void>;
  exec(name: string, command: readonly string[], options?: InsideOptions): Promise<string>;
  logs(name: string, lines: number): Promise<string>;
  copyOut(name: string, path: string, to: string): Promise<void>;
  published(name: string, inner: number): Promise<number>;
  memoryInUse(name: string): Promise<number>;
  named(filter: string): Promise<string[]>;
  makeNetwork(name: string): Promise<string>;
  removeNetwork(name: string): Promise<void>;
  throwawayOrphans(): Promise<ThrowawayOrphan[]>;
  throwawayOrphanNetworks(): Promise<ThrowawayOrphan[]>;
  throwawayOrphanProjects(): Promise<OrphanProject[]>;
  removeProject(project: string): Promise<void>;
  sweepThrowaways(sweeps: (checkout: string) => boolean): Promise<string[]>;
  imageThere(image: string): Promise<boolean>;
  build(image: string, context: string, args?: readonly string[]): Promise<void>;
  tag(image: string, as: string): Promise<void>;
  push(image: string): Promise<void>;
}

const quiet: Progress = { line: () => undefined };

const STILL_ENDING = /did not receive an exit event/;

const MEMORY_UNITS: Readonly<Record<string, number>> = {
  B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4, kB: 1000, KB: 1000, MB: 1000 ** 2, GB: 1000 ** 3, TB: 1000 ** 4,
};

const running = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

export function containersOn(commands: CommandRunner, progress: Progress = quiet): Containers {
  const docker = async (args: readonly string[], options: { accept?: number[]; stdin?: string; env?: Readonly<Record<string, string>>; said?: Progress } = {}) =>
    commands.run({ command: 'docker', args: [...args], ...(options.accept ? { accept: options.accept } : {}), ...(options.stdin !== undefined ? { stdin: options.stdin } : {}), ...(options.env ? { env: options.env } : {}) }, options.said ?? progress);
  const said = async (args: readonly string[]): Promise<string> => (await docker(args)).stdout.trim();
  const answered = async (args: readonly string[]): Promise<{ ok: boolean; said: string }> => {
    const told: string[] = [];
    const ran = await docker(args, { accept: [0, 1], said: { line: (line) => { told.push(line); } } });
    return { ok: ran.code === 0, said: told.join('\n').trim() };
  };
  const refusedUnlessGone = async (args: readonly string[], name: string, said: string, stillThere: () => Promise<boolean>): Promise<false> => {
    if (await stillThere()) throw new Error(`docker ${args.join(' ')} failed and ${name} is still there: ${said}`);
    return false;
  };
  const goneAfter = async (args: readonly string[], name: string, stillThere: () => Promise<boolean>): Promise<boolean> => {
    const ran = await answered(args);
    return ran.ok || refusedUnlessGone(args, name, ran.said, stillThere);
  };

  const containers: Containers = {
    async status(name) {
      const found = await docker(['inspect', '-f', '{{.State.Status}} {{.State.ExitCode}}', name], { accept: [0, 1], said: quiet });
      if (found.code !== 0) return undefined;
      const [state = '', code = ''] = found.stdout.trim().split(' ');
      return { state, code };
    },
    async addressOf(name) {
      const address = await said(['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', name]);
      if (address) noteContainerEndpoint(process.env, { host: address });
      return address;
    },
    async addressOn(name, network) {
      const address = await said(['inspect', '-f', `{{with index .NetworkSettings.Networks "${network}"}}{{.IPAddress}}{{end}}`, name]);
      if (!address) throw new Error(`${name} has no address on the network ${network}`);
      noteContainerEndpoint(process.env, { host: address });
      return address;
    },
    idOf: (name) => said(['inspect', '-f', '{{.Id}}', name]),
    async run(name, args) { await docker(['run', '-d', '--name', name, ...args]); },
    runToEnd: (args) => said(['run', '--rm', ...throwawayLabel(), ...args]),
    async start(name) { await docker(['start', name]); },
    async stop(name) { await docker(['stop', name]); },
    async restart(name) { await docker(['restart', name]); },
    async remove(name) {
      if (!await containers.status(name)) return;
      const stillThere = async () => (await containers.status(name)) !== undefined;
      const stop = ['stop', '--signal', 'KILL', '--timeout', '-1', name];
      const stopped = await answered(stop);
      const ended = stopped.ok || (STILL_ENDING.test(stopped.said) ? await goneAfter(['wait', name], name, stillThere) : await refusedUnlessGone(stop, name, stopped.said, stillThere));
      if (!ended) return;
      await goneAfter(['rm', '--volumes', name], name, stillThere);
    },
    exec: async (name, command, options = {}) => (await docker([
      'exec',
      ...(options.input !== undefined ? ['-i'] : []),
      ...(options.user !== undefined ? ['--user', options.user] : []),
      ...Object.entries(options.env ?? {}).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
      name,
      ...command,
    ], options.input !== undefined ? { stdin: options.input } : {})).stdout.trim(),
    async logs(name, lines) {
      const told: string[] = [];
      await docker(['logs', '--tail', String(lines), name], { said: { line: (line) => { told.push(line); } } });
      return told.join('\n').trim();
    },
    async copyOut(name, path, to) { await docker(['cp', `${name}:${path}`, to]); },
    async published(name, inner) {
      const first = (await said(['port', name, String(inner)])).split('\n')[0] ?? '';
      const port = Number(first.split(':').pop()?.trim());
      if (!Number.isInteger(port) || port <= 0) throw new Error(`${name} publishes no port for ${inner}: docker said ${first || 'nothing'}`);
      noteContainerEndpoint(process.env, { host: 'localhost', port });
      return port;
    },
    async memoryInUse(name) {
      const reading = await said(['stats', '--no-stream', '--format', '{{.MemUsage}}', name]);
      const used = /^([\d.]+)\s*([kKMGT]?i?B)\b/.exec(reading);
      const scale = used ? MEMORY_UNITS[used[2]!] : undefined;
      if (!used || scale === undefined) throw new Error(`Docker said "${reading}" for the memory ${name} uses`);
      return Math.round(Number(used[1]) * scale);
    },
    async makeNetwork(name) {
      await docker(['network', 'create', ...throwawayLabel(), name], { said: quiet });
      const gateway = (await said(['network', 'inspect', '-f', '{{range .IPAM.Config}}{{.Gateway}} {{end}}', name])).split(' ')[0];
      if (!gateway) throw new Error(`Docker made the network ${name} and names no gateway for it`);
      return gateway;
    },
    async removeNetwork(name) {
      const there = async () => (await docker(['network', 'inspect', '-f', '{{.Name}}', name], { accept: [0, 1], said: quiet })).code === 0;
      if (!await there()) return;
      await goneAfter(['network', 'rm', name], name, there);
    },
    named: async (filter) => (await said(['ps', '--filter', filter, '--format', '{{.Names}}'])).split('\n').filter(Boolean),
    throwawayOrphans: async () => orphansIn(await said(['ps', '-a', '--filter', `label=${CHECKOUT_LABEL}`, '--format', `{{.Names}} {{.Label "${LABEL}"}} {{.Label "${CHECKOUT_LABEL}"}}`]), running),
    throwawayOrphanNetworks: async () => orphansIn(await said(['network', 'ls', '--filter', `label=${CHECKOUT_LABEL}`, '--format', `{{.Name}} {{.Label "${LABEL}"}} {{.Label "${CHECKOUT_LABEL}"}}`]), running),
    throwawayOrphanProjects: async () => projectsIn(await said(['ps', '-a', '--filter', `label=${CHECKOUT_LABEL}`, '--filter', `label=${PROJECT_LABEL}`, '--format', `{{.Names}} {{.Label "${PROJECT_LABEL}"}} {{.Label "${LABEL}"}} {{.Label "${CHECKOUT_LABEL}"}}`]), running),
    async removeProject(project) {
      const of = async (kind: readonly string[]): Promise<string[]> => (await said([...kind, '--filter', `label=${PROJECT_LABEL}=${project}`, '--format', '{{.Name}}'])).split('\n').filter(Boolean);
      for (const name of (await said(['ps', '-a', '--filter', `label=${PROJECT_LABEL}=${project}`, '--format', '{{.Names}}'])).split('\n').filter(Boolean)) await containers.remove(name);
      for (const network of await of(['network', 'ls'])) await containers.removeNetwork(network);
      for (const volume of await of(['volume', 'ls'])) await goneAfter(['volume', 'rm', volume], volume, async () => (await docker(['volume', 'inspect', '-f', '{{.Name}}', volume], { accept: [0, 1], said: quiet })).code === 0);
    },
    async sweepThrowaways(sweeps) {
      const projects = (await containers.throwawayOrphanProjects()).filter((one) => sweeps(one.checkout));
      for (const { project } of projects) await containers.removeProject(project);
      const orphans = (await containers.throwawayOrphans()).filter((one) => sweeps(one.checkout));
      for (const orphan of orphans) await containers.remove(orphan.name);
      const networks = (await containers.throwawayOrphanNetworks()).filter((one) => sweeps(one.checkout));
      for (const network of networks) await containers.removeNetwork(network.name);
      return [...projects.map(({ project }) => project), ...orphans.map((one) => one.name), ...networks.map((one) => one.name)];
    },
    imageThere: async (image) => (await docker(['image', 'inspect', image], { accept: [0, 1], said: quiet })).code === 0,
    async build(image, context, args = []) { await docker(['build', '-q', ...args, '-t', image, context], { env: { DOCKER_BUILDKIT: '1' } }); },
    async tag(image, as) { await docker(['tag', image, as]); },
    async push(image) { await docker(['push', '-q', image]); },
  };
  return containers;
}
