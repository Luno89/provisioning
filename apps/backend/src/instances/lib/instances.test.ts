import { describe, expect, it } from 'vitest';
import { addressFollowed, inService, machinesKoala, machinesKoalaOf, stampServed } from './instances.js';

describe('an instance in service', () => {
  it('is one that is ready, or was ready and now upgrades itself or has rolled back a failed upgrade', () => {
    const served = '2026-10-23T00:00:00.000Z';
    expect(inService({ status: 'ready' })).toBe(true);
    expect(inService({ status: undefined })).toBe(true);
    expect(inService({ status: 'installing', servedAt: served })).toBe(true);
    expect(inService({ status: 'failed', servedAt: served })).toBe(true);
    expect(inService({ status: 'installing' })).toBe(false);
    expect(inService({ status: 'failed' })).toBe(false);
    expect(inService({ status: 'paused', servedAt: served })).toBe(false);
    expect(inService({ status: 'waiting' })).toBe(false);
    expect(inService({ status: 'joined', servedAt: served })).toBe(false);
  });

  it('remembers the first time it was ready, and keeps that through every later report', () => {
    const first = stampServed({ status: 'ready' as const, updatedAt: '2026-10-23T01:00:00.000Z' });
    expect(first.servedAt).toBe('2026-10-23T01:00:00.000Z');
    const upgrading = stampServed({ ...first, status: 'installing' as const, updatedAt: '2026-10-24T01:00:00.000Z' });
    expect(upgrading.servedAt).toBe('2026-10-23T01:00:00.000Z');
    const again = stampServed({ ...upgrading, status: 'ready' as const, updatedAt: '2026-10-25T01:00:00.000Z' });
    expect(again.servedAt).toBe('2026-10-23T01:00:00.000Z');
    expect(stampServed({ status: 'installing' as const, updatedAt: 'x' }).servedAt).toBeUndefined();
  });
});

describe('the Koala root names to its owner\'s machines', () => {
  const at = '2026-12-15T00:00:00.000Z';
  const installed = { url: 'http://100.64.0.7:30320', status: 'installing' as const, install: { state: 'installing' as const, revision: 1 } };

  it('is one in service, or one its machine has put on whose setup still runs', () => {
    expect(machinesKoala(installed)).toBe(true);
    expect(machinesKoala({ ...installed, install: { state: 'asked' as const, revision: 1 } })).toBe(true);
    expect(machinesKoala({ url: 'http://k', status: 'ready' as const })).toBe(true);
    expect(machinesKoala({ url: 'http://k', status: 'installing' as const, servedAt: at })).toBe(true);
  });

  it('is none still being put on, without an address, whose install failed, or that is being removed', () => {
    expect(machinesKoala({ ...installed, install: { state: 'installing' as const } })).toBe(false);
    expect(machinesKoala({ ...installed, url: '' })).toBe(false);
    expect(machinesKoala({ ...installed, status: 'failed' as const, install: { state: 'failed' as const, revision: 1 } })).toBe(false);
    expect(machinesKoala({ ...installed, removing: { at, why: 'its machine desk was removed' } })).toBe(false);
    expect(machinesKoala({ url: 'http://k', status: 'ready' as const, removing: { at, why: 'gone' } })).toBe(false);
  });

  it('is the first of a person\'s that is so', () => {
    const first = { ...installed, url: 'http://first' };
    expect(machinesKoalaOf([{ url: '', status: 'installing' as const }, first, { url: 'http://k', status: 'ready' as const }])).toBe(first);
    expect(machinesKoalaOf([{ url: '', status: 'installing' as const }])).toBeUndefined();
  });
});

describe('an instance\'s mesh address, following its machine\'s', () => {
  const refusal = { reason: 'no longer given', at: '2026-12-03T00:00:00.000Z' };

  it('takes the address root trusts for its machine, and none with the reason while root trusts none', () => {
    expect(addressFollowed({ meshIp: '100.64.0.9' }, { meshRefusal: refusal })).toEqual({ meshIp: undefined, meshRefusal: refusal });
    expect(addressFollowed({ meshRefusal: refusal }, { meshIp: '100.64.0.7' })).toEqual({ meshIp: '100.64.0.7', meshRefusal: undefined });
    expect(addressFollowed({ meshIp: '100.64.0.9' }, { meshIp: '100.64.0.7' })).toEqual({ meshIp: '100.64.0.7', meshRefusal: undefined });
    expect(addressFollowed({ meshIp: '100.64.0.9' }, {})).toEqual({ meshIp: undefined, meshRefusal: undefined });
  });

  it('changes nothing when it already holds what its machine holds', () => {
    expect(addressFollowed({ meshIp: '100.64.0.9' }, { meshIp: '100.64.0.9' })).toBeUndefined();
    expect(addressFollowed({ meshRefusal: refusal }, { meshRefusal: { ...refusal } })).toBeUndefined();
    expect(addressFollowed({ meshIp: '100.64.0.9' }, { meshIp: '100.64.0.9', meshRefusal: refusal })).toBeUndefined();
  });
});
