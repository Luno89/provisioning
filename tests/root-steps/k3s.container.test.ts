import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DisposableVm } from '../lib/disposable-vm.js';
import { inStepVm, runStep, stepVm } from '../lib/root-steps.js';

const DATA = '/var/lib/rancher/k3s-provisioning-lunorica';

describe('root\'s k3s on AlmaLinux', () => {
  let vm: DisposableVm;
  beforeAll(async () => {
    vm = await stepVm('step-k3s');
    const firewall = await runStep(vm, 'scripts/root-node/firewall.sh');
    if (firewall.code !== 0) throw new Error(`root's firewall, which the install sets up before k3s, did not apply:\n${firewall.out}`);
  });
  afterAll(async () => { await vm?.destroy(); });

  it('runs with its data in its own folder, confines its pods with SELinux, and is denied nothing', async () => {
    const ran = await runStep(vm, 'scripts/root-node/k3s.sh');
    expect(ran.code, ran.out).toBe(0);
    const runtime = await inStepVm(vm, `sudo /usr/local/bin/k3s --data-dir ${DATA} crictl info`);
    expect(runtime.out).toMatch(/"enableSelinux": true/);
    expect((await inStepVm(vm, `sudo ls -Zd ${DATA}`)).out).toMatch(/container_var_lib_t/);
    expect((await inStepVm(vm, 'sudo ausearch -m AVC,USER_AVC,SELINUX_ERR -ts boot')).out).toMatch(/<no matches>/);
  });

  it('changes nothing and keeps k3s running when run again, as an update runs it', async () => {
    const before = (await inStepVm(vm, 'systemctl show -p MainPID --value k3s-provisioning-lunorica')).out.trim();
    const ran = await runStep(vm, 'scripts/root-node/k3s.sh');
    expect(ran.code, ran.out).toBe(0);
    expect((await inStepVm(vm, 'systemctl show -p MainPID --value k3s-provisioning-lunorica')).out.trim()).toBe(before);
  });

  it('says why and ends, never waiting on, when k3s cannot start', async () => {
    await inStepVm(vm, 'sudo systemctl stop k3s-provisioning-lunorica && printf "cluster-cidr: not-a-cidr\\n" | sudo tee /etc/rancher/k3s/config.yaml.d/zz-broken.yaml >/dev/null');
    const ran = await runStep(vm, 'scripts/cluster.sh', {}, ['create', 'provisioning-lunorica']);
    expect(ran.code).not.toBe(0);
    expect(ran.out).toMatch(/journalctl -u k3s-provisioning-lunorica|did not start/);
  });
});
