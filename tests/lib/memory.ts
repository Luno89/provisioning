import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { RUN_VARIABLE } from '@koala/environments/run';
import { bytes } from '@koala/provision';

export interface Memory { totalMB: number; availableMB: number }
export interface ProgramRead { cmdline: string; status: string; cgroup: string; environ?: string }
export interface Program { name: string; holdsMB: number; givenMB?: number; pid?: number; parent?: number; run?: string; ending?: true }

const VIRTUAL_MACHINE = /^qemu-(system-.+|kvm)$/;
const QEMU_DEFAULT_MB = 128;
const MB_IN: Readonly<Record<string, number>> = { K: 1 / 1024, M: 1, G: 1024, T: 1024 ** 2 };
const NAMED = 8;
const KERNEL_THREADS = 2;

function said(meminfo: string, name: string): number {
  const kb = new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(meminfo)?.[1];
  if (!kb) throw new Error(`/proc/meminfo has no ${name}`);
  return Math.floor(Number(kb) / 1024);
}

const heldKb = (status: string, kind: string): number | undefined => {
  const kb = new RegExp(`^${kind}:\\s+(\\d+) kB`, 'm').exec(status)?.[1];
  return kb === undefined ? undefined : Number(kb);
};

const optionOf = (args: readonly string[], option: string): string | undefined => (args.includes(option) ? args[args.indexOf(option) + 1] : undefined);

function givenTo(vm: string, asked: string | undefined): number {
  if (asked === undefined) return QEMU_DEFAULT_MB;
  const [, size, unit = 'M'] = /^(?:size=)?(\d+)([KMGT])?B?(?:,|$)/i.exec(asked) ?? [];
  if (size === undefined) throw new Error(`${vm} was given memory as "${asked}", which cannot be read`);
  return Number(size) * MB_IN[unit.toUpperCase()]!;
}

function runBy(cgroup: string): string | undefined {
  const path = cgroup.trim().replace(/^0::/, '');
  const unit = path.split('/').find((part) => /\.(service|scope)$/.test(part) && !/^user@\d+\.service$/.test(part));
  if (path.startsWith('/kubepods') || unit === 'k3s.service') return 'this computer\'s cluster';
  const container = /^docker-([0-9a-f]{12})[0-9a-f]*\.scope$/.exec(unit ?? '')?.[1];
  return container === undefined ? unit : `Docker's container ${container}`;
}

const saidIn = (status: string, field: string): string | undefined => new RegExp(`^${field}:\\s+(\\S.*)$`, 'm').exec(status)?.[1];

function whoseIs({ status, environ = '' }: ProgramRead): Pick<Program, 'pid' | 'parent' | 'run'> {
  const [pid, parent] = [saidIn(status, 'Pid'), saidIn(status, 'PPid')];
  const run = environ.split('\0').find((one) => one.startsWith(`${RUN_VARIABLE}=`))?.slice(RUN_VARIABLE.length + 1);
  return {
    ...(pid === undefined ? {} : { pid: Number(pid) }),
    ...(parent === undefined ? {} : { parent: Number(parent) }),
    ...(run ? { run } : {}),
  };
}

function endingFrom(read: ProgramRead): Program | undefined {
  const whose = whoseIs(read);
  const over = saidIn(read.status, 'State')?.startsWith('Z') === true && Number(saidIn(read.status, 'Threads')) <= 1;
  if (whose.parent === undefined || whose.parent <= KERNEL_THREADS || over) return undefined;
  return { name: `${saidIn(read.status, 'Name')}, ending`, holdsMB: 0, ...whose, ending: true };
}

export function programFrom(read: ProgramRead): Program | undefined {
  const { cmdline, status, cgroup } = read;
  const own = heldKb(status, 'RssAnon');
  if (own === undefined) return endingFrom(read);
  const args = cmdline.split('\0');
  const command = basename(args[0]!.split(' ')[0]!).replace(/:$/, '');
  if (command === '') return undefined;
  const whose = whoseIs(read);
  const holdsMB = Math.floor((own + (heldKb(status, 'RssShmem') ?? 0)) / 1024);
  if (VIRTUAL_MACHINE.test(command)) {
    const named = optionOf(args, '-name')?.split(',')[0]!.replace(/^guest=/, '');
    const name = named === undefined ? 'a VM with no name' : `the VM ${named}`;
    return { name, holdsMB, givenMB: givenTo(name, optionOf(args, '-m')), ...whose };
  }
  const by = runBy(cgroup);
  if (by === undefined) return { name: command, holdsMB, ...whose };
  return { name: /\.(service|scope)$/.test(by) ? `${command} in ${by}` : by, holdsMB, ...whose };
}

function environOf(file: (name: string) => string): string {
  try {
    return file('environ');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EACCES') return '';
    throw err;
  }
}

function readOf(proc: string, pid: string): ProgramRead | undefined {
  const file = (name: string): string => readFileSync(join(proc, pid, name), 'utf8');
  try {
    return { cmdline: file('cmdline'), status: file('status'), cgroup: file('cgroup'), environ: environOf(file) };
  } catch (err) {
    if (['ENOENT', 'ESRCH'].includes((err as NodeJS.ErrnoException).code ?? '')) return undefined;
    throw err;
  }
}

export function programsNow(proc = '/proc'): Program[] {
  return readdirSync(proc).filter((entry) => /^\d+$/.test(entry)).flatMap((pid) => {
    const read = readOf(proc, pid);
    const program = read && programFrom(read);
    return program ? [program] : [];
  });
}

const stillToTake = (programs: readonly Program[]): number => programs.reduce((sum, { givenMB = 0, holdsMB }) => sum + Math.max(0, givenMB - holdsMB), 0);

export const memoryNow = (meminfo: string = readFileSync('/proc/meminfo', 'utf8'), programs: readonly Program[] = programsNow()): Memory =>
  ({ availableMB: Math.max(0, said(meminfo, 'MemAvailable') - stillToTake(programs)), totalMB: said(meminfo, 'MemTotal') });

export interface Computer { memory: Memory; programs: readonly Program[] }

export function computerNow(): Computer {
  const programs = programsNow();
  return { memory: memoryNow(undefined, programs), programs };
}

export interface RunMember { run: string; me: number; waits: ReadonlyMap<number, number> }
export interface GivenBack { mb: number; who: string[]; ending: boolean }

export function givenBack({ memory, programs }: Computer, { run, me, waits }: RunMember): GivenBack {
  const whole = Number(run.split(':')[0]);
  const ofRun = new Set(programs.flatMap((one) => (one.run === run && one.pid !== undefined ? [one.pid] : [])));
  const willEnd = (pid: number | undefined): boolean =>
    pid !== undefined && pid !== me && pid !== whole && ofRun.has(pid) && (waits.get(pid) ?? 0) <= memory.availableMB;
  const theirs = programs.filter((one) => one.givenMB !== undefined && willEnd(one.parent));
  return {
    mb: theirs.reduce((sum, { holdsMB, givenMB = 0 }) => sum + Math.max(holdsMB, givenMB), 0),
    who: [...new Set(theirs.map((one) => one.name))],
    ending: programs.some(({ ending, parent }) => ending === true && parent !== undefined && (parent === whole || ofRun.has(parent))),
  };
}

export function largestUsers(programs: readonly Program[]): string {
  const held = new Map<string, number>();
  for (const { name, holdsMB, givenMB = 0 } of programs) held.set(name, (held.get(name) ?? 0) + Math.max(holdsMB, givenMB));
  return [...held].sort(([, a], [, b]) => b - a).slice(0, NAMED).map(([name, mb]) => `${name} (${bytes(mb * 1024 ** 2)})`).join(', ');
}
