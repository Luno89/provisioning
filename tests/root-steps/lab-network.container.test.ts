import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DisposableVm } from '../lib/disposable-vm.js';
import { inStepVm, runStep, stepVm } from '../lib/root-steps.js';

const seen = (vm: DisposableVm) => inStepVm(vm, [
  'ip -br addr show koala-lab 2>&1',
  'sudo firewall-cmd --get-zone-of-interface=koala-lab 2>&1',
  'sudo nft list table inet koala_lab 2>&1 | grep -c masquerade',
  'cat /etc/qemu/bridge.conf 2>/dev/null | grep -c "^allow koala-lab$"',
  'sudo firewall-cmd --permanent --get-zone-of-interface=koala-lab 2>&1',
].join('; echo ---; ')).then((ran) => ran.out.split('---\n').map((part) => part.trim()));

describe('the lab\'s own network on the computer the daily run joins from', () => {
  let vm: DisposableVm;
  beforeAll(async () => { vm = await stepVm('step-lab-network'); });
  afterAll(async () => { await vm?.destroy(); });

  it('is a bridge at its gateway address, trusted for this run only, with its own NAT, and QEMU allowed onto it', async () => {
    const ran = await runStep(vm, 'scripts/lab-network.sh', {}, ['up']);
    expect(ran.code, ran.out).toBe(0);
    const [address, zone, nat, allowed, saved] = await seen(vm);
    expect(address).toMatch(/^koala-lab\s+\S+\s+10\.88\.0\.1\/24/);
    expect(zone).toBe('trusted');
    expect(nat).toBe('1');
    expect(allowed).toBe('1');
    expect(saved).not.toBe('trusted');
  });

  it('changes nothing when brought up again', async () => {
    const ran = await runStep(vm, 'scripts/lab-network.sh', {}, ['up']);
    expect(ran.code, ran.out).toBe(0);
    expect((await seen(vm))[3]).toBe('1');
  });

  it('leaves nothing behind when brought down, and down again is no error', async () => {
    const down = await runStep(vm, 'scripts/lab-network.sh', {}, ['down']);
    expect(down.code, down.out).toBe(0);
    const [address, zone, nat, allowed] = await seen(vm);
    expect(address).toMatch(/does not exist/);
    expect(zone).not.toBe('trusted');
    expect(nat).toBe('0');
    expect(allowed).toBe('0');
    expect((await runStep(vm, 'scripts/lab-network.sh', {}, ['down'])).code).toBe(0);
  });
});
