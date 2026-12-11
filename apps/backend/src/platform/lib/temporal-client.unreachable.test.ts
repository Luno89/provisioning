import { describe, expect, it, vi } from 'vitest';
import { DependencyStates } from '../services/DependencyStates.js';
import { DependencyDownError } from './dependencies.js';

vi.mock('@koala/engine-core/temporal-dial', async () => (await import('../testing/temporal-dial.js')).dialStandIn);
vi.mock('@koala/engine-core/temporal', async () => (await import('../testing/temporal-dial.js')).connectingWith(async () => { throw Object.assign(new Error('connect ECONNREFUSED 10.43.0.9:7233'), { code: 'ECONNREFUSED' }); }));

const { connectTemporalAs, getTemporalClient, refuseWorkWith, reportTemporalTo } = await import('./temporal-client.js');

describe('a backend that cannot reach Temporal', () => {
  it('answers with Temporal\'s state, since when and why, and shows Temporal down', async () => {
    const since = new Date('2026-12-11T08:00:00.000Z');
    const states = new DependencyStates({ process: 'backend', described: ['temporal'], now: () => since, log: () => undefined });
    reportTemporalTo(states);
    refuseWorkWith(async () => ({ owner: false, project: false }));
    connectTemporalAs({ temporal: { address: 'temporal.test:7233', namespace: 'koala' } as never, keys: { temporal: 'temporal-key', payload: 'payload-key' } as never });
    const refused = await getTemporalClient().catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(DependencyDownError);
    expect(refused).toMatchObject({ status: 503, dependency: 'temporal', since: since.toISOString(), reason: 'it refused the connection (ECONNREFUSED)' });
    expect(states.readiness().waitingOn).toEqual([{ dependency: 'temporal', name: 'Temporal', state: 'down', since: since.toISOString() }]);
    states.stop();
  });
});
