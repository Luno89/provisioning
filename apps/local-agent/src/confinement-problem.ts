import { ProcessNotStarted, type ProcessResult, type ProcessRun } from '@koala/engine-core/processes';
import { BWRAP, systemArgs } from './confinement.js';
import { BUBBLEWRAP_VERSION } from './join/pins.js';
import { packageFamilyOf, type PackageFamily } from './package-family.js';

export const USERNS_FILES = {
  appArmor: '/proc/sys/kernel/apparmor_restrict_unprivileged_userns',
  most: '/proc/sys/user/max_user_namespaces',
  unprivileged: '/proc/sys/kernel/unprivileged_userns_clone',
} as const;

export type Tried = Pick<ProcessResult, 'code' | 'stdout' | 'stderr'>;

export interface Trying {
  run(run: ProcessRun): Promise<Tried>;
}

export interface ConfinementCheck {
  platform: NodeJS.Platform;
  home: string;
  processes: Trying;
  read(file: string): Promise<string | undefined>;
}

export type ConfinementFault =
  | { kind: 'no-linux' | 'missing' }
  | { kind: 'too-old'; version: string }
  | { kind: 'app-armor' | 'namespaces-off' | 'clone-off' | 'refused'; said: string };

export const INSTALLS: Readonly<Record<Exclude<PackageFamily, 'none'>, string>> = {
  apt: 'sudo apt-get install -y bubblewrap',
  dnf: 'sudo dnf install -y bubblewrap',
};

const numbers = (version: string): number[] => version.split('.').map(Number);

function olderThan(version: string, least: string): boolean {
  const wanted = numbers(least);
  const at = numbers(version).findIndex((part, index) => part !== (wanted[index] ?? 0));
  return at !== -1 && numbers(version)[at]! < (wanted[at] ?? 0);
}

async function versionOf(processes: Trying): Promise<string | undefined> {
  try {
    const { stdout } = await processes.run({ command: BWRAP, args: ['--version'] });
    return /(\d+(?:\.\d+)+)/.exec(stdout)?.[1] ?? '0';
  } catch (err) {
    if (err instanceof ProcessNotStarted && err.code === 'ENOENT') return undefined;
    throw err;
  }
}

export async function confinementFault({ platform, home, processes, read }: ConfinementCheck): Promise<ConfinementFault | undefined> {
  if (platform !== 'linux') return { kind: 'no-linux' };
  const version = await versionOf(processes);
  if (version === undefined) return { kind: 'missing' };
  if (olderThan(version, BUBBLEWRAP_VERSION)) return { kind: 'too-old', version };
  const trial = await processes.run({ command: BWRAP, args: [...systemArgs(), '--tmpfs', home, '--remount-ro', '/', '--', '/usr/bin/true'] });
  if (trial.code === 0) return undefined;
  const said = (trial.stderr || trial.stdout).trim();
  const setTo = async (file: string, value: string): Promise<boolean> => (await read(file))?.trim() === value;
  if (await setTo(USERNS_FILES.appArmor, '1')) return { kind: 'app-armor', said };
  if (await setTo(USERNS_FILES.most, '0')) return { kind: 'namespaces-off', said };
  if (await setTo(USERNS_FILES.unprivileged, '0')) return { kind: 'clone-off', said };
  return { kind: 'refused', said };
}

export function faultSaid(fault: ConfinementFault, family: PackageFamily): string {
  const install = family === 'none' ? undefined : INSTALLS[family];
  switch (fault.kind) {
    case 'no-linux': return 'coding agents run only inside bubblewrap, which only Linux has, so Koala runs none on this computer';
    case 'missing': return `bubblewrap is not installed here, and coding agents run only inside it. ${install ? `Install it with: ${install}` : 'Install your system\'s bubblewrap package'}`;
    case 'too-old': return `bubblewrap ${fault.version} is installed here, and coding agents need ${BUBBLEWRAP_VERSION} or newer. ${install ? `Update it with: ${install}` : 'Update your system\'s bubblewrap package'}`;
    case 'app-armor': return `AppArmor keeps bubblewrap from making a sandbox here (${fault.said}), and coding agents run only inside it: run the command from My Machines again, which lets bubblewrap through`;
    case 'namespaces-off': return `user namespaces are turned off here (${fault.said}), and coding agents run only inside bubblewrap, which needs them. Turn them on with: sudo sysctl -w user.max_user_namespaces=15000`;
    case 'clone-off': return `user namespaces are turned off here (${fault.said}), and coding agents run only inside bubblewrap, which needs them. Turn them on with: sudo sysctl -w kernel.unprivileged_userns_clone=1`;
    case 'refused': return `bubblewrap cannot make a sandbox here, and coding agents run only inside it: ${fault.said}`;
  }
}

export async function confinementProblem(check: ConfinementCheck): Promise<string | undefined> {
  const fault = await confinementFault(check);
  return fault ? faultSaid(fault, packageFamilyOf(await check.read('/etc/os-release'))) : undefined;
}
