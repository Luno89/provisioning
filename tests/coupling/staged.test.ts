import { describe, expect, it } from 'vitest';
import { collectUnlessGiven, STAGED, tierEnv } from './staged.js';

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
