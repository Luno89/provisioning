import { describe, expect, it } from 'vitest';
import { failedReport, gatherEnv, judgedGather, type Gathered } from './artifacts.js';

const gathered: Gathered = { artifact: 'in-process', source: 'abc', commit: '698bc7368c21', at: '2026-11-23T12:31:00.000Z', workspaces: ['backend'], complete: true, timings: {} };

describe('which gathered runs the coupler judges', () => {
  it('refuses runs whose gather left no record, so a gather that stopped part way never leaves Koala judged as untested', () => {
    expect(() => judgedGather('in-process', { runs: true, gathered: undefined })).toThrow(/in-process.*no record of their gather/);
  });

  it('refuses a record of a gather whose runs are gone', () => {
    expect(() => judgedGather('live', { runs: false, gathered: { ...gathered, artifact: 'live' } })).toThrow(/live.*no runs/);
  });

  it('judges the runs of a recorded gather, and nothing for an artifact never gathered', () => {
    expect(judgedGather('in-process', { runs: true, gathered })).toBe(gathered);
    expect(judgedGather('live', { runs: false, gathered: undefined })).toBeUndefined();
  });
});

describe('the environment the gather runs tests in', () => {
  it('runs workflows sandboxed as production does, even when the shell asked for Temporal debug mode', () => {
    expect(gatherEnv({ PATH: '/bin', TEMPORAL_DEBUG: '1' }, '/runs')).toEqual({ PATH: '/bin', COUPLING_COVERAGE: '/runs' });
  });

  it('gathers nothing when the run is not covered, whatever the shell carried', () => {
    expect(gatherEnv({ PATH: '/bin', COUPLING_COVERAGE: '/old', TEMPORAL_DEBUG: '1' }, undefined)).toEqual({ PATH: '/bin' });
  });
});

describe('what a failed workspace gather says', () => {
  it('names each failing file and test under the workspace, and says so when the run recorded none', () => {
    expect(failedReport('backend', 'a.test.ts > one: boom\nb.test.ts: setup broke\n')).toBe('backend failed in:\n  a.test.ts > one: boom\n  b.test.ts: setup broke');
    expect(failedReport('backend', '')).toBe('backend failed with no failing test or file recorded: read its log');
  });
});
