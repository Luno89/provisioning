import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DisposableVm } from '../lib/disposable-vm.js';
import { inStepVm, runStep, stepVm } from '../lib/root-steps.js';

const ANCHOR = '/etc/pki/ca-trust/source/anchors/koala-lab.crt';
const AUTHORITY = '/root/caddy-root.crt';

describe('a lab root trusting its Caddy\'s own certificate authority', () => {
  let vm: DisposableVm;
  beforeAll(async () => {
    vm = await stepVm('step-lab-trust');
    const made = await inStepVm(vm, `sudo openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout /root/caddy-root.key -out ${AUTHORITY} -subj '/CN=Koala Lab Step Authority' -days 1 2>&1 && sudo chmod 600 ${AUTHORITY} && sudo useradd --system koala 2>&1`);
    if (made.code !== 0) throw new Error(`the stand-in for Caddy's authority could not be made: ${made.out}`);
  });
  afterAll(async () => { await vm?.destroy(); });

  it('is trusted by the host and readable by root\'s services, which run as koala, though Caddy keeps its copy to itself', async () => {
    const ran = await runStep(vm, 'scripts/root-node/lab-trust.sh', {}, [AUTHORITY]);
    expect(ran.code, ran.out).toBe(0);
    const read = await inStepVm(vm, `sudo -u koala head -1 ${ANCHOR}`);
    expect(read.code, read.out).toBe(0);
    expect(read.out.trim()).toBe('-----BEGIN CERTIFICATE-----');
    const trusted = await inStepVm(vm, 'trust list --filter=ca-anchors | grep -c "Koala Lab Step Authority"');
    expect(trusted.out.trim()).toBe('1');
  });

  it('changes nothing when run again', async () => {
    const ran = await runStep(vm, 'scripts/root-node/lab-trust.sh', {}, [AUTHORITY]);
    expect(ran.code, ran.out).toBe(0);
    const trusted = await inStepVm(vm, 'trust list --filter=ca-anchors | grep -c "Koala Lab Step Authority"');
    expect(trusted.out.trim()).toBe('1');
  });

  it('refuses a file that is no certificate, leaving the trust it had', async () => {
    const ran = await runStep(vm, 'scripts/root-node/lab-trust.sh', {}, ['/etc/hostname']);
    expect(ran.code).not.toBe(0);
    expect(ran.out).toContain('/etc/hostname is not a certificate');
    const read = await inStepVm(vm, `sudo -u koala head -1 ${ANCHOR}`);
    expect(read.out.trim()).toBe('-----BEGIN CERTIFICATE-----');
  });
});
