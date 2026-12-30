import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';

type Asks = (args: readonly string[]) => boolean;

const always: Asks = () => true;
const verbOf = (args: readonly string[]): string | undefined => args.find((arg) => !arg.startsWith('-'));
const allBut = (...asking: string[]): Asks => (args) => {
  const verb = verbOf(args);
  return verb !== undefined && !asking.includes(verb);
};
const setting: Asks = (args) => /^set-/.test(verbOf(args) ?? '');
const unlessPersons = (asks: Asks): Asks => (args) => !args.includes('--user') && asks(args);

const SYSCTL_WRITES = /^(-w|--write|-p.*|--load.*|--system)$|=/;

const ASKS: Readonly<Record<string, Asks>> = {
  sudo: always,
  pkexec: always,
  su: always,
  run0: always,
  'firewall-cmd': always,
  systemctl: unlessPersons(allBut('cat', 'is-active', 'is-enabled', 'is-failed', 'is-system-running', 'list-timers', 'list-unit-files', 'list-units', 'show', 'status')),
  'systemd-run': unlessPersons(always),
  sysctl: (args) => args.some((arg) => SYSCTL_WRITES.test(arg)),
  resolvectl: allBut('query', 'service', 'status'),
  loginctl: allBut('list-sessions', 'list-users', 'session-status', 'show-session', 'show-user', 'user-status'),
  hostnamectl: setting,
  localectl: setting,
  timedatectl: setting,
};

export const asksForPassword = (program: string, args: readonly string[]): boolean => ASKS[program]?.(args) ?? false;

const SYSTEM_FOLDERS = ['/usr/', '/bin/', '/sbin/'];

const runnable = (file: string): boolean => {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch (err) {
    if (['EACCES', 'ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return false;
    throw err;
  }
};

export function ownProgram(command: string, env: Readonly<Record<string, string | undefined>>, cwd: string = process.cwd()): string | undefined {
  const candidates = command.includes('/') ? [resolve(cwd, command)] : (env.PATH ?? '').split(delimiter).filter(Boolean).map((folder) => join(folder, command));
  const found = candidates.find(runnable);
  if (found === undefined) return undefined;
  const real = realpathSync(found);
  return SYSTEM_FOLDERS.some((folder) => real.startsWith(folder)) ? found : undefined;
}
