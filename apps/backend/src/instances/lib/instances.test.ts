import { describe, expect, it } from 'vitest';
import { addressFollowed, inService, stampServed } from './instances.js';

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
