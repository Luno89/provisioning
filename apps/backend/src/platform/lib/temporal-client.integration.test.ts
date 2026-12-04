import { describe, expect, inject, it } from 'vitest';
import { connectTemporalAs, getTemporalClient, refuseWorkWith, reportTemporalTo } from './temporal-client.js';
import { testKeys } from '../testing/keys.js';

describe('a Koala reaching its Temporal namespace', () => {
  it('tells this process Temporal answers only once its namespace is ready, never when readying it failed', async () => {
    const told: string[] = [];
    reportTemporalTo({ failed: (_dependency, err) => { told.push('failed'); return err; }, answered: () => { told.push('answered'); } });
    refuseWorkWith(async () => ({ owner: false, project: false }));
    connectTemporalAs({ temporal: { address: inject('temporalTlsAddress'), namespace: 'x'.repeat(1_001), caPath: inject('temporalCa') }, keys: testKeys('temporal-client') });
    await expect(getTemporalClient()).rejects.toThrow();
    expect(told).toEqual(['failed']);
  });
});
