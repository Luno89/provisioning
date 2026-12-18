import { describe, expect, it } from 'vitest';
import { collectUnlessGiven, ownerOfTag, runTag, STAGED, tierEnv } from './staged.js';

describe('the process a staged run names', () => {
  it('is read back from the run\'s tag as that process\'s pid and the moment it started, so a pid taken again later is not it', () => {
    expect(ownerOfTag(runTag({ pid: 4242, started: '987654' }))).toEqual({ pid: 4242, started: '987654' });
  });

  it('gives each run of one process a tag of its own', () => {
    expect(runTag({ pid: 4242, started: '987654' })).not.toBe(runTag({ pid: 4242, started: '987654' }));
  });

  it('is none for a tag that names no process, as the runs staged before tags named theirs', () => {
    expect(ownerOfTag('d0e5e6e1-4baa-4a35-bfa1-ffe59f22ab5d')).toBeUndefined();
    expect(ownerOfTag('12345678-1234-4234-8234-123456789012')).toBeUndefined();
  });
});

describe('which runs keep what their tests prove', () => {
  it('keeps proofs from a run started straight through vitest, as an agent runs one file, unless the run said otherwise', () => {
    const direct: NodeJS.ProcessEnv = {};
    const asked: NodeJS.ProcessEnv = { COUPLING_COVERAGE: 'off' };

    collectUnlessGiven(direct);
    collectUnlessGiven(asked);

    expect(direct.COUPLING_COVERAGE).toBe(STAGED);
    expect(asked.COUPLING_COVERAGE).toBe('off');
  });

  it('keeps none from a tier run unless it is asked to, as the gather asks, since a tier\'s budget is measured without collecting', () => {
    expect(tierEnv({ PATH: '/bin' })).toEqual({ PATH: '/bin', COUPLING_COVERAGE: 'off' });
    expect(tierEnv({ PATH: '/bin', COUPLING_COVERAGE: '/staged' })).toEqual({ PATH: '/bin', COUPLING_COVERAGE: '/staged' });
  });
});
