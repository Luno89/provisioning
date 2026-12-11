import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DisposableVm } from '../lib/disposable-vm.js';
import { inStepVm, runStep, stepVm } from '../lib/root-steps.js';

describe('root\'s firewall on AlmaLinux', () => {
  let vm: DisposableVm;
  beforeAll(async () => { vm = await stepVm('step-firewall'); });
  afterAll(async () => { await vm?.destroy(); });

  it('opens only SSH and HTTPS from outside, closing the HTTP an older root opened, lets pods reach only the API, kubelet and node metrics, and keeps the mesh a zone of its own', async () => {
    const older = await inStepVm(vm, 'sudo systemctl enable --now firewalld && sudo firewall-cmd --permanent --zone=public --add-service=http && sudo firewall-cmd --reload');
    expect(older.code, older.out).toBe(0);
    const ran = await runStep(vm, 'scripts/root-node/firewall.sh');
    expect(ran.code, ran.out).toBe(0);
    expect((await inStepVm(vm, 'sudo firewall-cmd --zone=public --list-services')).out.trim().split(' ').sort()).toEqual(['dhcpv6-client', 'https', 'ssh']);
    expect((await inStepVm(vm, 'sudo firewall-cmd --zone=public --list-ports')).out.trim()).toBe('');
    const rules = (await inStepVm(vm, 'sudo firewall-cmd --zone=public --list-rich-rules')).out;
    for (const port of ['6443', '9100', '10250']) expect(rules).toMatch(new RegExp(`source address="10\\.42\\.0\\.0/16".*port port="${port}" protocol="tcp" accept`));
    expect(rules.trim().split('\n')).toHaveLength(3);
    expect((await inStepVm(vm, 'sudo firewall-cmd --permanent --get-zones')).out).toMatch(/\bkoala-mesh\b/);
  });

  it('changes nothing when run again, as an update runs it', async () => {
    const before = (await inStepVm(vm, 'sudo firewall-cmd --list-all-zones | sha256sum')).out;
    const ran = await runStep(vm, 'scripts/root-node/firewall.sh');
    expect(ran.code, ran.out).toBe(0);
    expect((await inStepVm(vm, 'sudo firewall-cmd --list-all-zones | sha256sum')).out).toBe(before);
  });
});
