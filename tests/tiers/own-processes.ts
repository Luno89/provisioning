import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { afterAll, inject } from 'vitest';
import { SetupFailed } from '@koala/provision/testing/setup-failed';

interface Program { pid: number; parent: number; state: string; command: string; args: string[] }

const read = (pid: number): Program[] => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const [state = '', parent = '0'] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
    return [{ pid, parent: Number(parent), state, command: args.join(' '), args }];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ESRCH') return [];
    throw err;
  }
};

export function liveDescendants(root: number, programs: readonly Program[]): Program[] {
  const found: Program[] = [];
  const parents = new Set([root]);
  for (let grew = true; grew;) {
    grew = false;
    for (const program of programs) {
      if (!parents.has(program.parent) || parents.has(program.pid)) continue;
      parents.add(program.pid);
      found.push(program);
      grew = true;
    }
  }
  return found.filter((program) => program.state !== 'Z');
}

const listeningInodes = (port: number): Set<string> => {
  const inodes = new Set<string>();
  for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
    for (const line of readFileSync(table, 'utf8').split('\n').slice(1)) {
      const fields = line.trim().split(/\s+/);
      const [, local = '', , state = ''] = fields;
      if (state === '0A' && parseInt(local.slice(local.lastIndexOf(':') + 1), 16) === port) inodes.add(fields[9] ?? '');
    }
  }
  return inodes;
};

const socketsOf = (pid: number): string[] => {
  try {
    return readdirSync(`/proc/${pid}/fd`).flatMap((fd) => {
      try {
        const target = readlinkSync(`/proc/${pid}/fd/${fd}`);
        return target.startsWith('socket:[') ? [target.slice(8, -1)] : [];
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw err;
      }
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ESRCH') return [];
    throw err;
  }
};

export function listenerIsOwn(port: number, root: number): boolean {
  const inodes = listeningInodes(port);
  if (inodes.size === 0) return false;
  const programs = readdirSync('/proc').filter((name) => /^\d+$/.test(name)).flatMap((name) => read(Number(name)));
  return [root, ...liveDescendants(root, programs).map((program) => program.pid)].some((pid) => socketsOf(pid).some((inode) => inodes.has(inode)));
}

const killed = (pid: number): void => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
};

const layerPlaces = (): string[] => {
  const mongo = (inject as (key: string) => unknown)('mongoPlace') as { dbPath?: unknown } | undefined;
  return typeof mongo?.dbPath === 'string' ? [mongo.dbPath] : [];
};

const inPlaces = (program: Program, places: readonly string[]): boolean =>
  program.args.some((arg) => places.some((place) => arg === place || arg.startsWith(`${place}/`)));

export function whoseLeft(left: readonly Program[], places: readonly string[]): { own: Program[]; layer: Program[] } {
  const layer = new Set<number>();
  for (let grew = true; grew;) {
    grew = false;
    for (const program of left) {
      if (layer.has(program.pid) || !(inPlaces(program, places) || layer.has(program.parent))) continue;
      layer.add(program.pid);
      grew = true;
    }
  }
  return { own: left.filter((program) => !layer.has(program.pid)), layer: left.filter((program) => layer.has(program.pid)) };
}

const named = (programs: readonly Program[]): string => programs.map((program) => `${program.pid} ${program.command}`).join(', ');
const counted = (programs: readonly Program[]): string => `${programs.length} program${programs.length === 1 ? '' : 's'}`;

afterAll(() => {
  const programs = readdirSync('/proc').filter((name) => /^\d+$/.test(name)).flatMap((name) => read(Number(name)));
  const left = liveDescendants(process.pid, programs);
  if (left.length === 0) return;
  for (const program of left) killed(program.pid);
  const { own, layer } = whoseLeft(left, layerPlaces());
  const ofLayer = `the layer's setup left ${counted(layer)} of the layer's own dependency running`;
  if (own.length === 0) throw new SetupFailed(`${ofLayer} in this file's run, now killed: ${named(layer)}`);
  const beside = layer.length === 0 ? '' : `; ${ofLayer} beside it, also killed: ${named(layer)}`;
  throw new Error(`this file left ${counted(own)} of its own running after its last afterAll, now killed: ${named(own)}${beside}`);
});
