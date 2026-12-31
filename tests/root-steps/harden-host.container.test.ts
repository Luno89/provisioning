import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DisposableVm } from '../lib/disposable-vm.js';
import { SELINUX_DENIALS } from '../lib/release-lab.js';
import { inStepVm, runStep, stepVm } from '../lib/root-steps.js';

describe('root\'s hardening on AlmaLinux', () => {
  let vm: DisposableVm;
  beforeAll(async () => { vm = await stepVm('step-harden'); });
  afterAll(async () => { await vm?.destroy(); });

  it('allows SSH by key for the admin alone, hides kernel pointers, keeps the journal on disk, updates daily and confines Docker, denying itself nothing', async () => {
    const ran = await runStep(vm, 'scripts/root-node/harden-host.sh', { LAB: '1' });
    expect(ran.code, ran.out).toBe(0);
    const ssh = (await inStepVm(vm, 'sudo sshd -T')).out;
    expect(ssh).toMatch(/^permitrootlogin no$/m);
    expect(ssh).toMatch(/^passwordauthentication no$/m);
    expect(ssh).toMatch(/^allowusers almalinux$/m);
    expect((await inStepVm(vm, 'sysctl -n kernel.kptr_restrict net.ipv4.conf.all.accept_redirects')).out.trim().split('\n')).toEqual(['2', '0']);
    expect((await inStepVm(vm, 'sudo ls /var/log/journal/*/ | head -1')).out).toMatch(/system\.journal/);
    expect((await inStepVm(vm, 'systemctl is-enabled dnf-automatic.timer')).out.trim()).toBe('enabled');
    expect((await inStepVm(vm, 'sudo cat /etc/docker/daemon.json')).out).toMatch(/"selinux-enabled": true/);
    expect((await inStepVm(vm, SELINUX_DENIALS)).out).toMatch(/<no matches>/);
    expect((await inStepVm(vm, 'command -v unzip')).code, 'root has no unzip to unpack Terraform\'s pinned providers with').toBe(0);
  });

  it('lets the registry be published on root\'s mesh address at boot, before Tailscale has brought the address up, so machines can pull again after root restarts', async () => {
    expect((await inStepVm(vm, 'sysctl -n net.ipv4.ip_nonlocal_bind')).out.trim()).toBe('1');
    const bound = await inStepVm(vm, 'ip -br addr | grep -c 100.64.0.1/ ; python3 -c "import socket; s = socket.socket(); s.bind((\'100.64.0.1\', 5001)); s.listen(); print(\'bound\')"');
    expect(bound.out.trim().split('\n')).toEqual(['0', 'bound']);
  });

  it('changes nothing when run again, as an update runs it', async () => {
    const files = '/etc/sysctl.d/90-koala.conf /etc/systemd/journald.conf.d/90-koala.conf /etc/docker/daemon.json /etc/ssh/sshd_config.d/*koala*';
    const before = (await inStepVm(vm, `sudo cat ${files} | sha256sum`)).out;
    const ran = await runStep(vm, 'scripts/root-node/harden-host.sh', { LAB: '1' });
    expect(ran.code, ran.out).toBe(0);
    expect((await inStepVm(vm, `sudo cat ${files} | sha256sum`)).out).toBe(before);
  });

  it('leaves restic where backup.sh and restore.sh find it when an operator runs them with sudo, and keeps it when run again', async () => {
    const installed = (await inStepVm(vm, 'sudo stat -c %Y /usr/local/bin/restic')).out.trim();
    const again = await runStep(vm, 'scripts/root-node/harden-host.sh', { LAB: '1' });
    expect(again.code, again.out).toBe(0);
    expect((await inStepVm(vm, 'sudo stat -c %Y /usr/local/bin/restic')).out.trim(), 'hardening again downloaded restic again').toBe(installed);
    for (const [script, args] of [['backup.sh', []], ['restore.sh', ['latest']]] as const) {
      const ran = await runStep(vm, `scripts/root-node/${script}`, { REPO_DIR: '/var/empty' }, args);
      expect(ran.out, `${script} as an operator runs it`).not.toMatch(/restic is not/);
    }
  });

  it('runs its daily security update to the end, restarting what the update left running on old libraries', async () => {
    const ran = await inStepVm(vm, 'until said="$(sudo systemctl start dnf-automatic.service 2>&1)"; do echo "$said"; echo "$said" | grep -q "D-Bus connection terminated" || break; done; echo "failed=$(systemctl is-failed dnf-automatic.service)"; sudo journalctl -u dnf-automatic.service --no-pager | tail -15');
    expect(ran.out, ran.out).toMatch(/^failed=inactive$/m);
  });
});
