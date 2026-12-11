import { describe, expect, it } from 'vitest';
import { temporalProbeProblems, temporalProbeScript, type TemporalProbeResult } from './temporal-probe.js';

const healthy: TemporalProbeResult = {
  signed: 'allowed',
  unsigned: 'refused (code=16: UNAUTHENTICATED: missing token)',
  otherKey: 'refused (code=16: UNAUTHENTICATED: invalid signature)',
  plainText: 'refused (Failed to connect before the deadline)',
  internalFrontend: 'ECONNREFUSED',
};

describe('the Temporal probe run from the instance backend pod', () => {
  it('passes when signed is allowed, unsigned and wrong-key are refused by auth, plainText fails, and internalFrontend is closed', () => {
    expect(temporalProbeProblems(healthy)).toEqual([]);
  });

  it('names the actual error when the signed call fails instead of hiding it behind "refused"', () => {
    expect(temporalProbeProblems({ ...healthy, signed: 'refused (Failed to connect before the deadline)' })).toEqual([
      "Temporal did not allow a token signed by the instance's own key: refused (Failed to connect before the deadline)",
    ]);
  });

  it('refuses to count a transport outage or connect timeout as an auth refusal on unsigned or otherKey', () => {
    expect(temporalProbeProblems({
      ...healthy,
      unsigned: 'refused (Failed to connect before the deadline)',
      otherKey: 'refused (ECONNREFUSED)',
    })).toEqual([
      'the unsigned check could not reach Temporal: refused (Failed to connect before the deadline)',
      'the wrong-key check could not reach Temporal: refused (ECONNREFUSED)',
    ]);
  });

  it('reports any unauthorized access or open internal frontend', () => {
    expect(temporalProbeProblems({
      signed: 'allowed',
      unsigned: 'allowed',
      otherKey: 'allowed',
      plainText: 'allowed',
      internalFrontend: 'reached',
    })).toEqual([
      'Temporal answered a call that carried no token',
      'Temporal answered a token signed by another key',
      'Temporal answered a connection without TLS',
      "another pod reached Temporal's internal frontend, which checks nothing",
    ]);
  });

  it('embeds the subject and pod IP in the probe script and records error details instead of a bare catch', () => {
    const script = temporalProbeScript('instance-live', '10.42.0.19');
    expect(script).toContain('"instance-live"');
    expect(script).toContain('"10.42.0.19"');
    expect(script).toContain('catch (err)');
  });
});
