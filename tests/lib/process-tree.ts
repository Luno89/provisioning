import { readdirSync, readFileSync } from 'node:fs';
import { processKey, spokenTime, type ProcessRead, type TreeRead } from './stuck.js';

const LONGEST_COMMAND = 160;

const gone = (err: unknown): boolean => ['ENOENT', 'ESRCH'].includes((err as NodeJS.ErrnoException).code ?? '');
const notOurs = (err: unknown): boolean => ['EACCES', 'EPERM'].includes((err as NodeJS.ErrnoException).code ?? '');

function readOr<T>(read: () => T, missing: (err: unknown) => boolean): T | undefined {
  try {
    return read();
  } catch (err) {
    if (missing(err)) return undefined;
    throw err;
  }
}

interface Found extends ProcessRead { children: number[] }

function readProcess(pid: number): Found | undefined {
  const stat = readOr(() => readFileSync(`/proc/${pid}/stat`, 'utf8'), gone);
  const tasks = readOr(() => readdirSync(`/proc/${pid}/task`), gone);
  if (stat === undefined || tasks === undefined) return undefined;
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  let cpuMs = 0;
  const children: number[] = [];
  for (const task of tasks) {
    const sched = readOr(() => readFileSync(`/proc/${pid}/task/${task}/schedstat`, 'utf8'), gone);
    if (sched !== undefined) {
      const [ran = '0', waited = '0'] = sched.split(' ');
      cpuMs += (Number(ran) + Number(waited)) / 1e6;
    }
    const under = readOr(() => readFileSync(`/proc/${pid}/task/${task}/children`, 'utf8'), gone);
    if (under !== undefined) children.push(...under.split(' ').filter(Boolean).map(Number));
  }
  const io = readOr(() => readFileSync(`/proc/${pid}/io`, 'utf8'), (err) => gone(err) || notOurs(err));
  const wrote = io === undefined ? undefined : Number(/^wchar: (\d+)$/m.exec(io)?.[1]);
  return {
    pid,
    started: fields[19] ?? '',
    parent: Number(fields[1]),
    state: fields[0] ?? '',
    cpuMs,
    wrote,
    children,
  };
}

export interface Roots { trees: readonly number[]; alone?: readonly number[]; redraws?: readonly number[]; without?: ReadonlySet<string> }

const WRITING_NOT_COUNTED = 0;

export function readTree(roots: readonly number[] | Roots, at: number = Date.now()): TreeRead {
  const { trees, alone = [], redraws = [], without } = Array.isArray(roots) ? { trees: roots as readonly number[] } : roots as Roots;
  const processes: ProcessRead[] = [];
  const seen = new Set<number>();
  const walk = (pid: number, under: boolean): void => {
    if (seen.has(pid)) return;
    seen.add(pid);
    const found = readProcess(pid);
    if (!found || found.state === 'Z' || without?.has(processKey(found))) return;
    const { children, ...read } = found;
    processes.push(redraws.includes(pid) ? { ...read, wrote: WRITING_NOT_COUNTED } : read);
    if (under) for (const child of children) walk(child, true);
  };
  for (const root of trees) walk(root, true);
  for (const one of alone) walk(one, false);
  return { at, processes };
}

const STATES: Readonly<Record<string, string>> = { R: 'running', S: 'asleep', D: 'waiting on a disk', T: 'stopped', t: 'stopped', I: 'idle' };

function commandOf(pid: number): string {
  const line = readOr(() => readFileSync(`/proc/${pid}/cmdline`, 'utf8'), (err) => gone(err) || notOurs(err));
  if (line === undefined) return 'gone since, or not ours to read';
  const said = line.split('\0').filter(Boolean).join(' ');
  return said.length > LONGEST_COMMAND ? `${said.slice(0, LONGEST_COMMAND - 1)}…` : said;
}

export function treeSaid(tree: TreeRead): string[] {
  const within = new Set(tree.processes.map((one) => one.pid));
  const depthOf = (one: ProcessRead): number => {
    let depth = 0;
    for (let parent = tree.processes.find((other) => other.pid === one.parent); parent && within.has(parent.pid) && depth < tree.processes.length; parent = tree.processes.find((other) => other.pid === parent!.parent)) depth += 1;
    return depth;
  };
  return tree.processes.map((one) =>
    `  ${'  '.repeat(depthOf(one))}${one.pid} ${STATES[one.state] ?? 'in state'} (${one.state}), ${spokenTime(one.cpuMs)} of processor time so far${one.wrote === undefined ? ', its writing not ours to read' : ''}: ${commandOf(one.pid)}`);
}
