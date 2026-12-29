import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { APT, DNF4, DNF5, type PackageManager } from './package-cache.js';

export const REPO = path.resolve(import.meta.dirname, '../..');
export const SETUP_MADE_FOR = createHash('sha256').update(readFileSync(path.join(REPO, 'scripts/lib/system-setup.sh'))).digest('hex');
export const SUDO_LOG = '/var/log/koala-sudo.log';
export const PERSON = 'person';

export interface Distribution {
  image: string;
  manager: PackageManager;
  sudoInstalled: string;
}

const APT_SUDO = 'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq sudo >/dev/null';
const DNF_SUDO = 'dnf -y -q install sudo';

export const DISTRIBUTIONS = {
  Fedora: { image: 'fedora:44@sha256:15da97ed9aa94dd3d92c3925eb89520f6c80e07ea7ee24cba848d1f8b6912b3e', manager: DNF5, sudoInstalled: DNF_SUDO },
  AlmaLinux: { image: 'almalinux:10@sha256:ccf217024b3d5e268cc208d1edb384a1edee6359370cf6ea1ecbc42254e57375', manager: DNF4, sudoInstalled: DNF_SUDO },
  Ubuntu: { image: 'ubuntu:24.04@sha256:b70dd3c4c01054b2d52f59986b17a9b070612a0a8eee1bc8a8dde885bd120e18', manager: APT, sudoInstalled: APT_SUDO },
  Debian: { image: 'debian:13@sha256:3cda3ca472ce45507a5109c6a3907093e24d9ae67d55954c9a07a45665dafba2', manager: APT, sudoInstalled: APT_SUDO },
} as const satisfies Record<string, Distribution>;

export const personWithSudo = (sudoInstalled: string): string => [
  sudoInstalled,
  `useradd -m ${PERSON}`,
  `printf 'Defaults logfile=${SUDO_LOG}\\nDefaults loglinelen=0\\n${PERSON} ALL=(ALL) NOPASSWD: ALL\\n' > /etc/sudoers.d/${PERSON}`,
  `chmod 440 /etc/sudoers.d/${PERSON}`,
].join(' && ');

export const commandsInSudoLog = (log: string): string[] => log
  .split('\n')
  .map((line) => /COMMAND=(\S+)(.*)$/.exec(line))
  .filter((found): found is RegExpExecArray => found !== null)
  .map((found) => `${path.basename(found[1]!)}${found[2]}`)
  .filter((command) => command !== 'validate');
