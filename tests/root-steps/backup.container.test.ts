import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DisposableVm } from '../lib/disposable-vm.js';
import { inStepVm, runStep, stepVm } from '../lib/root-steps.js';

const REPOSITORY = '/var/lib/koala-backup-test-repository';

describe('root\'s backups on AlmaLinux, with the restic hardening installs', () => {
  let vm: DisposableVm;
  beforeAll(async () => {
    vm = await stepVm('step-backup');
    const hardened = await runStep(vm, 'scripts/root-node/harden-host.sh', { LAB: '1' });
    if (hardened.code !== 0) throw new Error(`root's hardening, which installs restic, did not finish: ${hardened.out}`);
  });
  afterAll(async () => { await vm?.destroy(); });

  it('makes the backup repository only where restic says there is none, and stops with restic\'s reason when one it cannot open is there', async () => {
    const made = await runStep(vm, 'scripts/root-node/backup.sh', { REPO_DIR: '/var/empty', BACKUP_REPOSITORY: REPOSITORY, BACKUP_PASSWORD: 'the-first-password' });
    expect(made.out, made.out).toMatch(/made the backup repository/);
    expect((await inStepVm(vm, `sudo env RESTIC_PASSWORD=the-first-password /usr/local/bin/restic -r ${REPOSITORY} cat config >/dev/null && echo opened`)).out.trim()).toBe('opened');
    const keys = (await inStepVm(vm, `sudo ls ${REPOSITORY}/keys | wc -l`)).out.trim();
    const refused = await runStep(vm, 'scripts/root-node/backup.sh', { REPO_DIR: '/var/empty', BACKUP_REPOSITORY: REPOSITORY, BACKUP_PASSWORD: 'not-the-password' });
    expect(refused.code).toBe(1);
    expect(refused.out).toMatch(/could not open the backup repository at \/var\/lib\/koala-backup-test-repository .*wrong password/s);
    expect(refused.out).not.toMatch(/made the backup repository|already exists/);
    expect((await inStepVm(vm, `sudo ls ${REPOSITORY}/keys | wc -l`)).out.trim()).toBe(keys);
  });
});
