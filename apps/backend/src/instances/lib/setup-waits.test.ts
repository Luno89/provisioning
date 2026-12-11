import { describe, expect, it } from 'vitest';
import type { Source } from '@koala/engine-core/until';
import { scriptedRollout, type Snapshot } from '@koala/provision/testing';
import { setupWaits, type MongoHeard } from './setup-waits.js';

const job = (name: string, status: Record<string, unknown>) => ({ kind: 'Job', metadata: { name, namespace: 'luno' }, status });
const jobs = (...items: object[]): Snapshot => ({ items });

function mongoSays(...heard: MongoHeard[]): Source<MongoHeard> & { closed: () => boolean } {
  let closed = false;
  const source = (listener: Parameters<Source<MongoHeard>>[0]) => {
    queueMicrotask(() => { for (const one of heard) listener.change(one); });
    return { close: () => { closed = true; } };
  };
  return Object.assign(source, { closed: () => closed });
}

const refused = { failed: { code: 18, message: 'Authentication failed.' } };
const unreachable = { failed: { message: 'connect ECONNREFUSED 10.43.0.9:27017' } };

describe('what a setup step waits for before it runs', () => {
  it('waits for the instance\'s Mongo to answer, then for each step before it to finish, in order, saying what it still waits for', async () => {
    const cluster = scriptedRollout([
      [jobs(job('luno-move-data-3', { active: 1 })), jobs(job('luno-move-data-3', { succeeded: 1 }))],
      [jobs(job('luno-move-data-3', { succeeded: 1 }), job('luno-move-mongo-3', { active: 1 })), jobs(job('luno-move-data-3', { succeeded: 1 }), job('luno-move-mongo-3', { succeeded: 1 }))],
    ]);
    const mongo = mongoSays(unreachable, { answered: true });
    const said: string[] = [];
    await setupWaits('seed', ['luno-move-data-3', 'luno-move-mongo-3'], { cluster, namespace: 'luno', mongo, say: (what, waiting) => said.push(`${what} (${waiting})`) });
    expect(said).toEqual([
      'the instance\'s Mongo to answer before seed (connect ECONNREFUSED 10.43.0.9:27017)',
      'luno-move-data-3 to finish before seed (luno-move-data-3: running, not succeeded yet)',
      'luno-move-mongo-3 to finish before seed (luno-move-mongo-3: running, not succeeded yet)',
    ]);
    expect(cluster.listed).toEqual(['/apis/batch/v1/namespaces/luno/jobs?', '/apis/batch/v1/namespaces/luno/jobs?']);
    expect(mongo.closed()).toBe(true);
  });

  it('waits through a step before it that helm has not made yet', async () => {
    const cluster = scriptedRollout([[jobs(), jobs(job('luno-move-mongo-3', { succeeded: 1 }))]]);
    const said: string[] = [];
    await setupWaits('seed', ['luno-move-mongo-3'], { cluster, namespace: 'luno', mongo: mongoSays({ answered: true }), say: (what, waiting) => said.push(`${what} (${waiting})`) });
    expect(said).toEqual(['luno-move-mongo-3 to finish before seed (luno-move-mongo-3: not found yet, helm has not made it)']);
  });

  it('runs at once when it is the first step', async () => {
    const cluster = scriptedRollout([[jobs()]]);
    await setupWaits('move-data', [], { cluster, namespace: 'luno', mongo: mongoSays({ answered: true }) });
    expect(cluster.listed).toEqual([]);
  });

  it('stops, saying which step before it failed and why, since it can never run after it', async () => {
    const cluster = scriptedRollout([[jobs(job('luno-move-mongo-3', { failed: 1, conditions: [{ type: 'Failed', status: 'True', message: 'Job has reached the specified backoff limit' }] }))]]);
    await expect(setupWaits('seed', ['luno-move-mongo-3'], { cluster, namespace: 'luno', mongo: mongoSays({ answered: true }) }))
      .rejects.toThrow('luno-move-mongo-3 to finish before seed: luno-move-mongo-3 failed, so seed cannot run after it: Job has reached the specified backoff limit');
  });

  it('stops when the instance\'s Mongo refuses its own password, which no wait mends, and looks at no Job', async () => {
    const cluster = scriptedRollout([[jobs()]]);
    await expect(setupWaits('seed', ['luno-move-mongo-3'], { cluster, namespace: 'luno', mongo: mongoSays(unreachable, refused) }))
      .rejects.toThrow('the instance\'s Mongo to answer before seed: it refused its own password: Authentication failed.');
    expect(cluster.listed).toEqual([]);
  });
});
