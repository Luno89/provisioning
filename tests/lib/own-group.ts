import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Processes, ProcessRun } from '@koala/engine-core/processes';
import { here } from './processes.js';

const OWN_UNIT = /\/(koala-soak-\d+\.scope)(?:\/|$)/m;
const WATCH = 'ManagedOOMMemoryPressure';
const WATCHED = 'kill';
const WATCHDOG = 'systemd-oomd';
const RECORDER = join(import.meta.dirname, '..', 'soak-recorder.ts');
const HANDED = 'KOALA_SOAK_UNGROUPED';
const NO_SESSION = /^Failed to connect to .*\bbus\b|^System has not been booted with systemd/m;
const TOO_OLD = /^Unknown assignment: |\bunknown property\b/im;
const OF_RECORDER = ['ManagedOOMPreference=omit'];
const OF_SOAK = [`${WATCH}=${WATCHED}`, 'OOMPolicy=stop'];

export interface SoakGroup { unit: string; watchdog?: string; ungrouped?: string }

export interface SoakStarts { repo: string; code: () => string }

export interface GroupPlace {
  cgroup?: () => string;
  processes?: Processes;
  pid?: number;
  parent?: number;
  env?: NodeJS.ProcessEnv;
  node?: readonly string[];
  program?: readonly string[];
  replace?: (command: readonly string[]) => never;
  say?: (line: string) => void;
}

const scoped = (unit: string, properties: readonly string[], command: readonly string[]): string[] =>
  ['systemd-run', '--user', '--scope', '--quiet', `--unit=${unit}`, ...properties.flatMap((property) => ['-p', property]), '--', ...command];

export function soakStartOf(unit: string, ungrouped: string, command: readonly string[]): { command: readonly string[]; env: NodeJS.ProcessEnv } {
  if (ungrouped === '') return { command: scoped(unit, OF_SOAK, command), env: process.env };
  return { command, env: { ...process.env, [HANDED]: JSON.stringify({ recorder: process.pid, unit, reason: ungrouped }) } };
}

function becomes(command: readonly string[]): never {
  const program = process as NodeJS.Process & { execve?: (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => never };
  if (!program.execve) throw new Error(`it becomes the process that records how it ends with what Node has from 22.15 on, and this is Node ${process.version}`);
  return program.execve('/usr/bin/env', ['env', ...command], process.env);
}

const broken = (why: string): Error => new Error(`it runs in a memory group of its own, and this person's systemd is there but could not give it one: ${why}`);

async function lacking(processes: Processes, run: ProcessRun, missing: RegExp): Promise<{ lacks: string } | { said: string }> {
  const answer = await processes.run(run).catch((err: Error & { code?: unknown }) => {
    if (err.code === 'ENOENT') return { lacks: err.message };
    throw broken(err.message);
  });
  if ('lacks' in answer) return answer;
  if (answer.code === 0) return { said: answer.stdout.trim() };
  const why = answer.stderr.trim() || `${run.command} exited ${answer.code}`;
  if (missing.test(why)) return { lacks: why };
  throw broken(why);
}

const watchOf = (processes: Processes, unit: string): Promise<{ lacks: string } | { said: string }> =>
  lacking(processes, { command: 'systemctl', args: ['--user', 'show', '-p', WATCH, '--value', unit] }, NO_SESSION);

async function whyNoGroup(processes: Processes, pid: number): Promise<string> {
  const asked = await watchOf(processes, `koala-soak-${pid}.scope`);
  if ('lacks' in asked) return asked.lacks;
  const [command, ...args] = scoped(`koala-soak-${pid}-try.scope`, ['CollectMode=inactive-or-failed', ...OF_RECORDER, ...OF_SOAK], ['true']);
  const made = await lacking(processes, { command: command!, args }, TOO_OLD);
  return 'lacks' in made ? made.lacks : '';
}

async function watchdogOf(processes: Processes): Promise<string> {
  const answer = await processes.run({ command: 'systemctl', args: ['is-active', WATCHDOG] });
  return answer.stdout.trim() || answer.stderr.trim() || `systemctl exited ${answer.code}`;
}

function startSaid({ unit, watchdog, ungrouped }: SoakGroup): string {
  if (ungrouped !== undefined) return `this computer cannot give the soak a memory group of its own (${ungrouped}), so it runs in the terminal's own group: a memory shortage may end the terminal and the soak with it, and nothing outside that group would record how it ended. A soak that finishes, fails or is stopped is recorded as always`;
  return `the soak runs in a memory group of its own, ${unit}. ${watchdog === 'active'
    ? 'If this computer runs short of memory, the watchdog ends the soak and not your terminal'
    : `The memory watchdog (${WATCHDOG}) is not running on this computer (${watchdog}), so nothing here ends a group that runs short of memory: a shortage is the kernel's to settle, and it may end any program, your terminal's included`}. However it ends is recorded, and the next soak of this commit says so if it was cut short`;
}

function handedBy(parent: number, env: NodeJS.ProcessEnv): SoakGroup | undefined {
  const handed = env[HANDED];
  if (handed === undefined) return undefined;
  delete env[HANDED];
  const { recorder, unit, reason } = JSON.parse(handed) as { recorder: number; unit: string; reason: string };
  return recorder === parent ? { unit, ungrouped: reason } : undefined;
}

async function groupItIsIn(processes: Processes, unit: string): Promise<SoakGroup> {
  const watch = await watchOf(processes, unit);
  if ('lacks' in watch) throw broken(watch.lacks);
  if (watch.said !== WATCHED) throw new Error(`the memory watchdog does not watch ${unit}, the group it runs in (${WATCH} is ${watch.said}, not ${WATCHED})`);
  return { unit, watchdog: await watchdogOf(processes) };
}

export async function inItsOwnGroup({ repo, code }: SoakStarts, {
  cgroup = () => readFileSync('/proc/self/cgroup', 'utf8'),
  processes = here,
  pid = process.pid,
  parent = process.ppid,
  env = process.env,
  node = [process.execPath, ...process.execArgv],
  program = process.argv.slice(1),
  replace = becomes,
  say = console.log,
}: GroupPlace = {}): Promise<SoakGroup> {
  const own = OWN_UNIT.exec(cgroup())?.[1];
  const group = own === undefined ? handedBy(parent, env) : await groupItIsIn(processes, own);
  if (group) {
    say(startSaid(group));
    return group;
  }
  const ungrouped = await whyNoGroup(processes, pid);
  const recorder = [...node, RECORDER, `koala-soak-${pid}${ungrouped === '' ? '.scope' : ''}`, repo, code(), ungrouped, ...node, ...program];
  return replace(ungrouped === '' ? scoped(`koala-soak-${pid}-record.scope`, OF_RECORDER, recorder) : recorder);
}
