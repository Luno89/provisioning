import { describe, expect, it } from 'vitest';
import { MECHANICS_CHECKS } from '../../apps/backend/src/eval/level2/mechanics.js';
import { checksLiveScenarios, e2eEnv, MEASURED_STACK, NOT_ON_AN_INSTANCE, shipChecks } from './e2e-env.js';

describe('the checks ship runs', () => {
  it('are every mechanics check but the ones named with why they cannot run on an instance, each of which exists', () => {
    const all = MECHANICS_CHECKS().map((scenario) => scenario.id);
    for (const id of Object.keys(NOT_ON_AN_INSTANCE)) expect(all).toContain(id);
    expect(shipChecks()).toEqual(all.filter((id) => !(id in NOT_ON_AN_INSTANCE)));
    expect(e2eEnv().CHECKS_LIVE_SCENARIOS!.split(',')).toEqual(shipChecks());
    expect(shipChecks()).toContain('mechanics-monitoring');
  });

  it('are what checks-live runs when nothing names its checks, and a check no scripted model plays is refused, so the suite never hinges on a model of the person\'s', () => {
    expect(checksLiveScenarios(undefined)).toEqual({ checks: shipChecks() });
    expect(checksLiveScenarios('mechanics-monitoring,mechanics-circling')).toEqual({ checks: ['mechanics-circling', 'mechanics-monitoring'] });
    expect(checksLiveScenarios('mechanics-monitoring,executor-does-one-task')).toEqual({ refused: expect.stringContaining('executor-does-one-task') });
  });

  it('measure what every live suite runs on a dev stack started measuring, so each pass keeps a proof the next ship places a change by', () => {
    expect(e2eEnv().COUPLING_LIVE).toBe('1');
    expect(MEASURED_STACK).toEqual({ COUPLING_LIVE: '1' });
  });
});
