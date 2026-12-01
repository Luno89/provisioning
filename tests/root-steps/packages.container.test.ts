import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DisposableVm } from '../lib/disposable-vm.js';
import { inStepVm, runStep, stepVm } from '../lib/root-steps.js';

describe('root\'s packages on AlmaLinux', () => {
  let vm: DisposableVm;
  beforeAll(async () => { vm = await stepVm('step-packages'); });
  afterAll(async () => { await vm?.destroy(); });

  it('are each there and running at the pinned version, and running the step again changes nothing, whatever AlmaLinux updated since the base image was built', async () => {
    const first = await runStep(vm, 'scripts/root-node/packages.sh');
    expect(first.code, first.out).toBe(0);
    const before = (await inStepVm(vm, 'rpm -qa | sort | sha256sum')).out;
    const again = await runStep(vm, 'scripts/root-node/packages.sh');
    expect(again.code, again.out).toBe(0);
    expect((await inStepVm(vm, 'rpm -qa | sort | sha256sum')).out).toBe(before);
    const seen = (await inStepVm(vm, [
      'systemctl is-active docker tailscaled firewalld',
      "rpm -q --qf '%{VERSION}\\n' docker-ce",
      'node -v',
      '/usr/local/bin/cosign version | grep GitVersion',
      'rpm -q k3s-selinux container-selinux',
    ].join('; '))).out;
    expect(seen).toMatch(/^active\nactive\nactive\n/);
    expect(seen).toMatch(/^29\.9\.0$/m);
    expect(seen).toMatch(/^v22\./m);
    expect(seen).toMatch(/GitVersion:\s+v3\.1\.3/);
    expect(seen).toMatch(/^k3s-selinux-1\.6-1\.el9/m);
  });
});
