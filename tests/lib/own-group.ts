import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Processes } from '@koala/engine-core/processes';
import { here } from './processes.js';

const OWN_UNIT = /\/(koala-soak-\d+\.scope)(?:\/|$)/m;
const WATCH = 'ManagedOOMMemoryPressure';
const WATCHED = 'kill';
const WATCHDOG = 'systemd-oomd';
const RECORDER = join(import.meta.dirname, '..', 'soak-recorder.ts');

export interface SoakGroup { unit: string; watchdog: string }

export interface SoakStarts { repo: string; code: () => string }

export interface GroupPlace {
  cgroup?: () => string;
  processes?: Processes;
  pid?: number;
  node?: readonly string[];
  program?: readonly string[];
  replace?: (command: readonly string[]) => never;
  say?: (line: string) => void;
}

const scoped = (unit: string, properties: readonly string[], command: readonly string[]): string[] =>
  ['systemd-run', '--user', '--scope', '--quiet', `--unit=${unit}`, ...properties.flatMap((property) => ['-p', property]), '--', ...command];

export const inSoakGroup = (unit: string, command: readonly string[]): string[] => scoped(unit, [`${WATCH}=${WATCHED}`, 'OOMPolicy=stop'], command);

function becomes(command: readonly string[]): never {
  const program = process as NodeJS.Process & { execve?: (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => never };
  if (!program.execve) throw new Error(`it moves into a memory group of its own with what Node has from 22.15 on, and this is Node ${process.version}`);
  return program.execve('/usr/bin/env', ['env', ...command], process.env);
}

async function watchOf(processes: Processes, unit: string): Promise<string> {
  const refused = (why: string): Error => new Error(`it runs only in a memory group of its own, so a memory shortage ends it and nothing beside it, and this person's systemd could not be asked for one: ${why}`);
  const answer = await processes.run({ command: 'systemctl', args: ['--user', 'show', '-p', WATCH, '--value', unit] }).catch((err: Error) => { throw refused(err.message); });
  if (answer.code !== 0) throw refused(answer.stderr.trim() || `systemctl exited ${answer.code}`);
  return answer.stdout.trim();
}

async function watchdogOf(processes: Processes): Promise<string> {
  const answer = await processes.run({ command: 'systemctl', args: ['is-active', WATCHDOG] });
  return answer.stdout.trim() || answer.stderr.trim() || `systemctl exited ${answer.code}`;
}

const startSaid = ({ unit, watchdog }: SoakGroup): string => `the soak runs in a memory group of its own, ${unit}. ${watchdog === 'active'
  ? 'If this computer runs short of memory, the watchdog ends the soak and not your terminal'
  : `The memory watchdog (${WATCHDOG}) is not running on this computer (${watchdog}), so nothing here ends a group that runs short of memory: a shortage is the kernel's to settle, and it may end any program, your terminal's included`}. However it ends is recorded, and the next soak of this commit says so if it was cut short`;

export async function inItsOwnGroup({ repo, code }: SoakStarts, {
  cgroup = () => readFileSync('/proc/self/cgroup', 'utf8'),
  processes = here,
  pid = process.pid,
  node = [process.execPath, ...process.execArgv],
  program = process.argv.slice(1),
  replace = becomes,
  say = console.log,
}: GroupPlace = {}): Promise<SoakGroup> {
  const own = OWN_UNIT.exec(cgroup())?.[1];
  const unit = own ?? `koala-soak-${pid}.scope`;
  const watch = await watchOf(processes, unit);
  if (own === undefined) return replace(scoped(`koala-soak-${pid}-record.scope`, ['ManagedOOMPreference=omit'], [...node, RECORDER, unit, repo, code(), ...node, ...program]));
  if (watch !== WATCHED) throw new Error(`the memory watchdog does not watch ${own}, the group it runs in (${WATCH} is ${watch}, not ${WATCHED})`);
  const group = { unit, watchdog: await watchdogOf(processes) };
  say(startSaid(group));
  return group;
}
