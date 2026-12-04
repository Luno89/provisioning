import { describe, expect, it } from 'vitest';
import { meshRechecked, meshReported } from './mesh-trust.js';

const AT = '2026-12-03T10:00:00.000Z';
const refusedNow = (ip: string) => ({ reason: `Koala's private network does not give ${ip} to one of your machines, so Koala does not take it as this machine's address`, at: AT });

describe('a machine reporting its mesh address', () => {
  it('takes an address the private network gives the owner\'s machines, clearing an earlier refusal', () => {
    expect(meshReported({}, '100.64.0.7', ['100.64.0.7', 'fd7a::7'], AT)).toEqual({ set: { meshIp: '100.64.0.7' }, unset: ['meshRefusal'], when: { meshIp: null } });
    expect(meshReported({ meshRefusal: refusedNow('100.64.0.9') }, '100.64.0.7', ['100.64.0.7'], AT)).toEqual({ set: { meshIp: '100.64.0.7' }, unset: ['meshRefusal'], when: { meshIp: null } });
  });

  it('changes nothing when the address it reports is the one already trusted', () => {
    expect(meshReported({ meshIp: '100.64.0.7' }, '100.64.0.7', ['100.64.0.7'], AT)).toBeUndefined();
  });

  it('refuses an address the private network does not give the owner\'s machines, saying why, and stops trusting the one it had', () => {
    expect(meshReported({ meshIp: '100.64.0.7' }, '100.64.0.9', ['100.64.0.7'], AT)).toEqual({ set: { meshRefusal: refusedNow('100.64.0.9') }, unset: ['meshIp'], when: { meshIp: '100.64.0.7' } });
    expect(meshReported({}, '100.64.0.9', [], AT)).toEqual({ set: { meshRefusal: refusedNow('100.64.0.9') }, unset: ['meshIp'], when: { meshIp: null } });
  });

  it('makes each change only while the record still trusts what was read, so a change made meanwhile is not undone', () => {
    expect(meshReported({ meshIp: '100.64.0.5' }, '100.64.0.7', ['100.64.0.7'], AT)?.when).toEqual({ meshIp: '100.64.0.5' });
  });

  it('changes nothing when it reports again an address already refused for the same reason', () => {
    expect(meshReported({ meshRefusal: { ...refusedNow('100.64.0.9'), at: 'earlier' } }, '100.64.0.9', [], AT)).toBeUndefined();
  });
});

describe('a machine\'s trusted mesh address, checked again', () => {
  it('changes nothing while the private network still gives the owner\'s machines the address, or when none is trusted', () => {
    expect(meshRechecked({ meshIp: '100.64.0.7' }, ['100.64.0.7'], AT)).toBeUndefined();
    expect(meshRechecked({}, [], AT)).toBeUndefined();
    expect(meshRechecked({ meshRefusal: refusedNow('100.64.0.9') }, [], AT)).toBeUndefined();
  });

  it('stops trusting an address the private network no longer gives them, saying why', () => {
    expect(meshRechecked({ meshIp: '100.64.0.7' }, ['100.64.0.8'], AT)).toEqual({
      set: { meshRefusal: { reason: 'Koala\'s private network no longer gives 100.64.0.7 to one of your machines, so Koala stopped trusting it as this machine\'s address', at: AT } },
      unset: ['meshIp'],
      when: { meshIp: '100.64.0.7' },
    });
  });
});
