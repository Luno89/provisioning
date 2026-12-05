import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDisposableVm, findFreePort, type DisposableVm } from './disposable-vm.js';
import { startLabSwitch, type LabSwitch } from './lab-switch.js';
import { inVm } from './lab-root.js';

describe('a disposable VM whose QEMU cannot start', () => {
  let held: Server;
  let port: number;
  beforeAll(async () => {
    port = await findFreePort();
    held = createServer();
    await new Promise<void>((resolve) => held.listen(port, '0.0.0.0', resolve));
  });
  afterAll(async () => { await new Promise((resolve) => held.close(resolve)); });

  it('fails at once with QEMU\'s own reason, never waiting for a boot that cannot come', async () => {
    await expect(createDisposableVm('cannot-start', { os: 'almalinux-10', memoryMB: 1024, imageCaches: false, forwards: [{ host: port, guest: 443 }] }))
      .rejects.toThrow(/QEMU ended .*Could not set up host forwarding/);
  });
});

describe('a VM booted from the disk of one that turned cloud-init off, as root does', () => {
  let lab: LabSwitch;
  let first: Awaited<ReturnType<typeof createDisposableVm>> | undefined;
  let copy: DisposableVm | undefined;
  const kept = mkdtempSync(join(tmpdir(), 'vm-disk-'));
  beforeAll(async () => { lab = await startLabSwitch(); });
  afterAll(async () => {
    await first?.destroy();
    await copy?.destroy();
    await lab?.close();
    rmSync(kept, { recursive: true, force: true });
  });

  it('comes up as that VM, on its key, with its disk and its address on the lab network, though cloud-init does not run', async () => {
    first = await createDisposableVm('hardened', { os: 'almalinux-10', memoryMB: 2048, imageCaches: false, lan: { connect: lab.port, address: '10.77.9.1/24' } });
    const hardened = await inVm(first, 'echo kept | sudo tee /etc/koala-kept >/dev/null && sudo touch /etc/cloud/cloud-init.disabled && sudo sync');
    expect(hardened.code, hardened.out).toBe(0);
    await inVm(first, 'sudo systemctl poweroff');
    await first.exited;
    const disk = join(kept, 'disk.qcow2');
    copyFileSync(join(first.state.workDir, 'disk.qcow2'), disk);
    const identity = first.identity;
    await first.destroy();
    first = undefined;
    copy = await createDisposableVm('hardened-copy', { os: 'almalinux-10', memoryMB: 2048, imageCaches: false, baseImage: disk, identity, lan: { connect: lab.port, address: '10.77.9.1/24' } });
    const seen = await inVm(copy, 'cat /etc/koala-kept; ip -br addr | grep -c "10.77.9.1/24"');
    expect(seen.code, seen.out).toBe(0);
    expect(seen.out.trim().split('\n')).toEqual(['kept', '1']);
  });
});
