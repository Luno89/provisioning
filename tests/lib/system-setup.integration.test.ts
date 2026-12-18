import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { localCommands } from '@koala/provision';
import { containersOn, throwawayLabel } from '@koala/provision/testing';
import { VM_TOOLS } from './disposable-vm.js';

const containers = containersOn(localCommands(process.env));
const REPO = path.resolve(import.meta.dirname, '../..');
const FEDORA = 'fedora:44@sha256:15da97ed9aa94dd3d92c3925eb89520f6c80e07ea7ee24cba848d1f8b6912b3e';
const UBUNTU = 'ubuntu:24.04@sha256:b70dd3c4c01054b2d52f59986b17a9b070612a0a8eee1bc8a8dde885bd120e18';
const SUDO_LOG = '/var/log/koala-sudo.log';
const PERSON = 'person';

const started: string[] = [];
afterEach(async () => {
  for (const name of started.splice(0)) await containers.remove(name);
});

interface Computer {
  asRoot(script: string): Promise<string>;
  asPerson(script: string): Promise<string>;
  ranAsRoot(): Promise<string[]>;
}

async function computer(image: string, sudoInstalled: string): Promise<Computer> {
  const name = `koala-system-setup-${randomUUID().slice(0, 8)}`;
  await containers.run(name, [...throwawayLabel(), '-v', `${REPO}:${REPO}:ro`, image, 'sleep', 'infinity']);
  started.push(name);
  const as = (user: string) => (script: string) => containers.exec(name, ['bash', '-c', `${script} 2>&1`], { user });
  const asRoot = as('0');
  await asRoot([
    sudoInstalled,
    `useradd -m ${PERSON}`,
    `printf 'Defaults logfile=${SUDO_LOG}\\nDefaults loglinelen=0\\n${PERSON} ALL=(ALL) NOPASSWD: ALL\\n' > /etc/sudoers.d/${PERSON}`,
    `chmod 440 /etc/sudoers.d/${PERSON}`,
  ].join(' && '));
  return {
    asRoot,
    asPerson: as(PERSON),
    ranAsRoot: async () => (await asRoot(`touch ${SUDO_LOG} && cat ${SUDO_LOG}`))
      .split('\n')
      .map((line) => /COMMAND=(\S+)(.*)$/.exec(line))
      .filter((found): found is RegExpExecArray => found !== null)
      .map((found) => `${path.basename(found[1]!)}${found[2]}`)
      .filter((command) => command !== 'validate'),
  };
}

const setUp = (...checks: string[]) => [
  'set -euo pipefail',
  '. /etc/os-release',
  `. ${REPO}/scripts/lib/system-setup.sh`,
  'root_plan_begun',
  ...checks,
  'root_plan_carried_out',
].join('\n');

const VM_TOOLS_WANTED = 'vm_tools_wanted "$ID" "${ID_LIKE:-}"';
const EVERYTHING_HERE = [
  'node_wanted',
  'docker_installed_wanted "$ID" "${ID_LIKE:-}" "$VERSION_ID" "${VERSION_CODENAME:-}"',
  `docker_group_wanted ${PERSON}`,
  VM_TOOLS_WANTED,
];

const planned = (said: string): string[] => said.split('\n').filter((line) => line.startsWith('    sudo ')).map((line) => line.slice('    sudo '.length));

const VM_READY = [
  ...VM_TOOLS.map((tool) => `command -v ${tool} >/dev/null || echo "${tool} is missing"`),
  'cd "$(mktemp -d)"',
  'printf "#cloud-config\\n" > user-data && printf "instance-id: koala\\n" > meta-data',
  'cloud-localds seed.iso user-data meta-data && test -s seed.iso && echo seed made',
  'qemu-img create -q -f qcow2 base.qcow2 1G && qemu-img create -q -f qcow2 -F qcow2 -b base.qcow2 disk.qcow2 2G && echo overlay made',
  'qemu-system-x86_64 -netdev help | grep -qx user && qemu-system-x86_64 -netdev help | grep -qx socket && echo user and socket networks',
  'qemu-system-x86_64 -device help | grep -q \'"virtio-net-pci"\' && qemu-system-x86_64 -device help | grep -q \'"virtio-blk-pci"\' && echo virtio devices',
  'ssh-keygen -q -t ed25519 -N "" -f key && echo key made',
].join('\n');

describe.each([
  { family: 'Fedora', image: FEDORA, sudoInstalled: 'dnf -y -q install sudo', packages: 'rpm -qa | sort | sha256sum', docker: /^dnf .* install docker-ce-29\.9\.0 docker-ce-cli-29\.9\.0 / },
  { family: 'Ubuntu', image: UBUNTU, sudoInstalled: 'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq sudo curl ca-certificates >/dev/null', packages: 'dpkg-query -W | sort | sha256sum', docker: /^env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-ce=5:29\.9\.0-1~ubuntu\.24\.04~noble / },
])('npm run setup on a fresh $family computer, as a person who may use sudo', ({ image, sudoInstalled, packages, docker }) => {
  it('runs as root exactly the commands it showed, only for what is missing, and nothing at all once everything is there', async () => {
    const box = await computer(image, sudoInstalled);

    const vmOnly = planned(await box.asPerson(`${setUp(VM_TOOLS_WANTED)}\nvm_tools_checked`));
    expect(vmOnly.length).toBeGreaterThan(0);
    expect(await box.ranAsRoot()).toEqual(vmOnly);
    expect((await box.asPerson(VM_READY)).split('\n')).toEqual(['seed made', 'overlay made', 'user and socket networks', 'virtio devices', 'key made']);

    const rest = planned(await box.asPerson(setUp(...EVERYTHING_HERE)));
    expect(rest.some((command) => /qemu/.test(command))).toBe(false);
    expect(rest.some((command) => docker.test(command))).toBe(true);
    expect(await box.ranAsRoot()).toEqual([...vmOnly, ...rest]);
    expect(await box.asPerson('docker --version')).toMatch(/^Docker version 29\.9\.0,/);
    expect(await box.asPerson('/usr/local/bin/node -v && /usr/local/bin/npm -v >/dev/null && stat -c %U "$(readlink -f /usr/local/bin/node)"')).toMatch(/^v22\.23\.4\nroot\s*$/);
    expect((await box.asRoot(`id -nG ${PERSON}`)).split(/\s+/)).toContain('docker');

    const before = await box.asRoot(packages);
    expect(await box.asPerson(setUp(...EVERYTHING_HERE))).toMatch(/Nothing on this computer needs root, so sudo is not asked/);
    expect(await box.ranAsRoot()).toEqual([...vmOnly, ...rest]);
    expect(await box.asRoot(packages)).toBe(before);
  });
});
