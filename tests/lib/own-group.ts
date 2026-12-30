import { readFileSync } from 'node:fs';
import type { Processes } from '@koala/engine-core/processes';
import { here } from './processes.js';

const NIGHTLY = 'koala-soak.service';
const OWN_UNIT = /\/(koala-soak\.service|koala-soak-\d+\.scope)(?:\/|$)/m;
const WATCH = 'ManagedOOMMemoryPressure';
const WATCHED = 'kill';

export interface GroupPlace {
  cgroup?: () => string;
  processes?: Processes;
  pid?: number;
  program?: readonly string[];
  replace?: (command: readonly string[]) => void;
  say?: (line: string) => void;
}

function becomes(command: readonly string[]): void {
  const program = process as NodeJS.Process & { execve?: (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => void };
  if (!program.execve) throw new Error(`it moves into a memory group of its own with what Node has from 22.15 on, and this is Node ${process.version}`);
  program.execve('/usr/bin/env', ['env', ...command], process.env);
}

async function watchOf(processes: Processes, unit: string): Promise<string> {
  const refused = (why: string): Error => new Error(`it runs only in a memory group of its own, so a memory shortage ends it and nothing beside it, and this person's systemd could not be asked for one: ${why}`);
  const answer = await processes.run({ command: 'systemctl', args: ['--user', 'show', '-p', WATCH, '--value', unit] }).catch((err: Error) => { throw refused(err.message); });
  if (answer.code !== 0) throw refused(answer.stderr.trim() || `systemctl exited ${answer.code}`);
  return answer.stdout.trim();
}

export async function inItsOwnGroup({
  cgroup = () => readFileSync('/proc/self/cgroup', 'utf8'),
  processes = here,
  pid = process.pid,
  program = [process.execPath, ...process.execArgv, ...process.argv.slice(1)],
  replace = becomes,
  say = console.log,
}: GroupPlace = {}): Promise<void> {
  const own = OWN_UNIT.exec(cgroup())?.[1];
  const unit = own ?? `koala-soak-${pid}.scope`;
  const watch = await watchOf(processes, unit);
  if (own !== undefined) {
    if (watch === WATCHED) return;
    throw new Error(`the memory watchdog does not watch ${own}, the group it runs in (${WATCH} is ${watch}, not ${WATCHED})${own === NIGHTLY ? '; `npm run soak:schedule` installs the nightly service again, watched' : ''}`);
  }
  say(`the soak runs in a memory group of its own, ${unit}: if this computer runs short of memory, the watchdog ends the soak and not your terminal. Whether it did is in \`journalctl --user -u ${unit}\``);
  replace(['systemd-run', '--user', '--scope', '--quiet', `--unit=${unit}`, '-p', `${WATCH}=${WATCHED}`, '--', ...program]);
}
