import { createServer, type Server } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDisposableVm, findFreePort } from './disposable-vm.js';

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
