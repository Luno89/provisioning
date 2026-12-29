import { afterEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { nextServed } from '../../engine-host/temporal/testing/served-stream.js';
import { keepPayloadsIn } from '../../platform/lib/db-interface.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { testKeys } from '../../platform/testing/keys.js';
import type { RoleConfig } from '../../platform/index.js';
import { seedAll } from '../../scripts/seed-all.js';
import { BenchService } from '../../checks/services/BenchService.js';
import type { BenchPlan } from '../../checks/lib/bench.js';
import type { TemporalBridge } from '../../infrastructure/index.js';
import type { StreamActivities } from '../../engine-host/temporal/activities.js';
import type { StreamWorkerRun } from '../../engine-host/temporal/stream-worker.js';
import { tokensNotAsked } from '../testing/run-grants.js';
import type { EngineCore, EngineStreamDeps } from './engine.js';

const { engineCore, startEngineStream } = await import('./engine.js');

const OWNER = 'owner-1';
const streams: StreamWorkerRun[] = [];

afterEach(async () => {
  for (const stream of streams.splice(0)) await stream.stop();
});

async function streamOfAnInstance(): Promise<{ core: EngineCore; db: ReturnType<typeof memoryDatabase>; activities: StreamActivities }> {
  keepPayloadsIn({ uri: 'mongodb://127.0.0.1:1/koala', dbName: 'koala' });
  const db = memoryDatabase();
  await seedAll(db);
  await db.accounts.saveUser({ id: OWNER, email: 'owner@example.com', twoFactorEnabled: false, emailVerified: true, createdAt: '2026-12-28T00:00:00.000Z' });
  const role = { role: 'instance', instance: { id: 'inst-owner-1', ownerId: OWNER, rootUrl: 'https://root.example.com', rootPublicKeys: [] } } as unknown as RoleConfig;
  const core = engineCore({
    db,
    role,
    temporalBridge: mock<TemporalBridge>({ isReady: () => true }),
    machines: { choiceProblem: async () => undefined },
    checks: () => undefined,
    runTokens: tokensNotAsked(db.engine),
    models: { missing: async () => undefined, route: async () => { throw new Error('nothing in this test asks which model a chat runs on'); } },
    posted: () => undefined,
  });
  const served = nextServed<StreamActivities>();
  streams.push(startEngineStream({
    role,
    io: mock<EngineStreamDeps['io']>(),
    db,
    connection: { temporal: { address: '127.0.0.1:1', namespace: 'default', caPath: '/nowhere' }, keys: testKeys('engine-stream-start') } as unknown as EngineStreamDeps['connection'],
    core,
    models: mock<EngineStreamDeps['models']>(),
    notices: { post: async () => undefined, postTo: async () => undefined } as unknown as EngineStreamDeps['notices'],
    postNotice: () => undefined,
    workFailures: { runEnded: async () => undefined, workflowFailed: async () => undefined },
    storedFiles: mock<NonNullable<EngineStreamDeps['storedFiles']>>(),
    dependencies: mock<EngineStreamDeps['dependencies']>(),
    stopsNaming: (what, reason) => { throw new Error(`${what}: ${reason}`); },
  }));
  return { core, db, activities: await served };
}

describe('the bench\'s idle countdown running out, as an instance\'s stream worker hears it', () => {
  it('starts the owner\'s full run of checks through the bench, and keeps that it ran', async () => {
    const { core, db, activities } = await streamOfAnInstance();
    const started: { ownerId: string; plan: BenchPlan }[] = [];
    core.bench.service = new BenchService({
      store: db,
      scenarios: async () => [{ id: 'koala-cluster', agent: 'koala' }, { id: 'koala-long-story', agent: 'koala', onBench: false }],
      fingerprints: async () => ({ koala: 'print-1' }),
      start: async (ownerId, plan) => { started.push({ ownerId, plan }); },
      serving: async () => undefined,
      changes: { pending: async () => [], comparing: async () => undefined, settle: async () => undefined },
      earlier: async () => [],
      notifyChange: () => undefined,
      practices: { trials: async () => [], settle: async () => undefined },
      benchRunning: async () => false,
      agentsRunning: async () => false,
      idleTimer: async () => undefined,
      notify: () => undefined,
      modelMissing: async () => undefined,
      now: () => Date.parse('2026-12-28T12:00:00.000Z'),
    });

    expect(await activities.EngineBenchIdleActivity({ ownerId: OWNER })).toBe('started');

    expect(started).toEqual([{ ownerId: OWNER, plan: { trigger: { kind: 'full' }, scenarioIds: ['koala-cluster'] } }]);
    expect(await core.bench.service.state(OWNER)).toEqual({ ownerId: OWNER, benched: { koala: 'print-1' }, lastFullAt: '2026-12-28T12:00:00.000Z' });
  });

  it('does nothing while the backend has not wired its bench yet, and keeps nothing as run', async () => {
    const { db, activities } = await streamOfAnInstance();

    expect(await activities.EngineBenchIdleActivity({ ownerId: OWNER })).toBe('nothing');

    expect(await db.checks.getBenchState(OWNER)).toBeFalsy();
  });
});
