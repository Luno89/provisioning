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

const started: string[] = [];
afterEach(async () => {
  for (const name of started.splice(0)) await containers.remove(name);
});

async function computer(image: string): Promise<(script: string) => Promise<string>> {
  const name = `koala-setup-root-${randomUUID().slice(0, 8)}`;
  await containers.run(name, [...throwawayLabel(), '-v', `${REPO}:${REPO}:ro`, image, 'sleep', 'infinity']);
  started.push(name);
  return (script) => containers.exec(name, ['bash', '-c', `${script} 2>&1`], { user: '0' });
}

const setupRoot = (part: string) => `. /etc/os-release && . ${REPO}/scripts/setup-root.sh && ${part} "$ID" "\${ID_LIKE:-}"`;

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
  { family: 'Fedora', image: FEDORA, packages: 'rpm -qa | sort | sha256sum' },
  { family: 'Ubuntu', image: UBUNTU, packages: 'dpkg-query -W | sort | sha256sum' },
])('setup-root on a fresh $family computer', ({ image, packages }) => {
  it('installs every tool a disposable VM needs, each working, and a second run installs nothing and says so', async () => {
    const run = await computer(image);
    await run(setupRoot('vm_tools_installed'));
    expect((await run(VM_READY)).split('\n')).toEqual(['seed made', 'overlay made', 'user and socket networks', 'virtio devices', 'key made']);
    const before = await run(packages);
    expect(await run(setupRoot('vm_tools_installed'))).toMatch(/here already/);
    expect(await run(packages)).toBe(before);
  });
});
