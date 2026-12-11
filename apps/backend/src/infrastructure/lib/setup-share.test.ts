import { describe, expect, it } from 'vitest';
import { cpuLimitOf, setupShare } from './setup-share.js';

describe('how much of the machine a Koala\'s setup may use', () => {
  it('is all of it while nothing of the person\'s runs on the machine, since no one is using it', () => {
    expect(setupShare({ appsRunning: 0, measuredSeconds: 7200, freeCores: 0.5 })).toEqual({ capped: false, why: 'nothing of yours runs on this machine, so setup uses all of it' });
  });

  it('is all of it while the machine has been measured for less than an hour, since it has only just started', () => {
    expect(setupShare({ appsRunning: 2, measuredSeconds: 1800, freeCores: 0.5 })).toEqual({ capped: false, why: 'this machine has been measured for 30 min, less than an hour, so setup uses all of it' });
  });

  it('is what sat free on average over the last hour once apps run and the hour is measured, so the apps keep what they use', () => {
    expect(setupShare({ appsRunning: 2, measuredSeconds: 3600, freeCores: 1.5 })).toEqual({ capped: true, cores: 1.5, why: 'setup uses the 1.5 cores that sat free over the last hour, so your apps keep the rest' });
  });

  it('counts an hour measured a minute at a time as the hour', () => {
    expect(setupShare({ appsRunning: 1, measuredSeconds: 3540, freeCores: 2 })).toMatchObject({ capped: true, cores: 2 });
  });
});

describe('the cluster worker\'s CPU limit for a share', () => {
  it('canonicalizes whole cores as Kubernetes reports them, keeps millicores for fractions, and stays at or above the worker\'s 100m request', () => {
    expect(cpuLimitOf(2)).toBe('2');
    expect(cpuLimitOf(1)).toBe('1');
    expect(cpuLimitOf(1.5)).toBe('1500m');
    expect(cpuLimitOf(0.12345)).toBe('123m');
    expect(cpuLimitOf(0.05)).toBe('100m');
    expect(cpuLimitOf(0)).toBe('100m');
  });
});
