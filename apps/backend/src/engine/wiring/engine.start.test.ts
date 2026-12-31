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
import type { PublishArgs } from '../../engine-host/temporal/contracts.js';
import type { StreamWorkerRun } from '../../engine-host/temporal/stream-worker.js';
import { asPerson, COLLABORATOR_ROLE } from '../../platform/lib/permissions.js';
import { grantsOver, tokensNotAsked } from '../testing/run-grants.js';
import type { EngineCore, EngineStreamDeps } from './engine.js';

const { engineCore, startEngineStream } = await import('./engine.js');
const { TURN_LOG_CHANNEL, userRoom } = await import('../../engine-host/temporal/stream-worker.js');

const OWNER = 'owner-1';
const streams: StreamWorkerRun[] = [];

afterEach(async () => {
  for (const stream of streams.splice(0)) await stream.stop();
});

async function streamOfAnInstance(io: EngineStreamDeps['io'] = mock<EngineStreamDeps['io']>()): Promise<{ core: EngineCore; db: ReturnType<typeof memoryDatabase>; activities: StreamActivities }> {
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
    io,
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

describe('a turn in a project\'s chat, as an instance\'s stream worker tells it', () => {
  it('is told, once it reads what is live, only to those on the project who may see its builds', async () => {
    const heard: string[] = [];
    let toldAll: () => void = () => undefined;
    const told = new Promise<void>((done) => { toldAll = done; });
    const on = (id: string, as: string) => ({
      data: { principal: { kind: 'person', id, claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1', as }] } },
      emit: (channel: string) => { heard.push(`${id}: ${channel}`); toldAll(); },
    });
    const io = {
      to: (room: string) => ({ emit: (channel: string) => { heard.push(`${room}: ${channel}`); } }),
      in: () => ({ fetchSockets: async () => [on('ray', 'reader'), on('bo', 'collaborator')] }),
    } as unknown as EngineStreamDeps['io'];
    const { db, activities } = await streamOfAnInstance(io);
    await db.projects.saveProjectInfo({ id: 'p1', name: 'Shop', ownerId: OWNER, appType: 'local', createdAt: 'then', roles: [COLLABORATOR_ROLE, { id: 'reader', name: 'Reader', actions: [] }] });
    await db.engine.saveConversation({ id: 'c1', ownerId: OWNER, title: 'Shop', projectId: 'p1', messages: [], createdAt: 'then', updatedAt: 'then' });
    await grantsOver(db.engine).issue({ ownerId: OWNER, runId: 'turn-1', principal: asPerson(OWNER), startedBy: 'person', projectId: 'p1', conversationId: 'c1' });

    await activities.EnginePublishActivity({ ownerId: OWNER, turnId: 'turn-1', events: [{ type: 'tool.called', runId: 'turn-1', callId: 'call-1', name: 'app_drift', args: '{}', at: 'now' }] } as unknown as PublishArgs);
    await told;

    expect(await db.engine.turnAboutBuilds('turn-1')).toBe(true);
    expect(heard.filter((one) => one.endsWith(TURN_LOG_CHANNEL))).toEqual([`${userRoom(OWNER)}: ${TURN_LOG_CHANNEL}`, `bo: ${TURN_LOG_CHANNEL}`]);
  });
});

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
