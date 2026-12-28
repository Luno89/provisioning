import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import type { RoleConfig } from '../../platform/index.js';
import { seedAll } from '../../scripts/seed-all.js';
import { BenchService, type BenchDeps } from '../../checks/services/BenchService.js';
import type { TemporalBridge } from '../../infrastructure/index.js';
import { tokensNotAsked } from '../testing/run-grants.js';
import { engineCore } from './engine.js';

const OWNER = 'owner-1';
const NO_MODEL = 'No models available. Deploy a vLLM or TabbyAPI app, or register an OpenAI-compatible endpoint.';

function heard<T>(): { promise: Promise<T>; hear: (value: T) => void } {
  let hear: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => { hear = done; });
  return { promise, hear };
}

async function wiredForOwner() {
  const db = memoryDatabase();
  await seedAll(db);
  await db.accounts.saveUser({ id: OWNER, email: 'owner@example.com', twoFactorEnabled: false, emailVerified: true, createdAt: '2026-12-14T00:00:00.000Z' });
  const model = { missing: NO_MODEL as string | undefined };
  const runStarted = heard<{ type: string; workflowId: string; memo: unknown }>();
  const workflow = {
    start: async (type: string, options: { workflowId: string; memo?: unknown }) => {
      runStarted.hear({ type, workflowId: options.workflowId, memo: options.memo });
      return { workflowId: options.workflowId };
    },
    getHandle: () => { throw new Error('the memory keeper asked for no workflow handle'); },
  };
  const temporalBridge = mock<TemporalBridge>({ isReady: () => true, client: { workflow } as unknown as TemporalBridge['client'] });
  const core = engineCore({
    db,
    role: { role: 'instance', instance: { id: 'inst-owner-1', ownerId: OWNER, rootUrl: 'https://root.example.com', rootPublicKeys: [] } } as unknown as RoleConfig,
    temporalBridge,
    machines: { choiceProblem: async () => undefined },
    checks: () => undefined,
    runTokens: tokensNotAsked(db.engine),
    models: { missing: async () => model.missing, route: async () => { throw new Error('nothing in this test asks which model a chat runs on'); } },
    posted: () => undefined,
  });
  const benchCounted = heard<{ ownerId: string; idleMs: number }>();
  const benchDeps: Pick<BenchDeps, 'store' | 'idleTimer' | 'modelMissing'> = {
    store: db,
    idleTimer: async (ownerId, idleMs) => { benchCounted.hear({ ownerId, idleMs }); },
    modelMissing: async () => model.missing,
  };
  core.bench.service = new BenchService(Object.assign(mock<BenchDeps>(), benchDeps));
  return { db, core, model, runStarted, benchCounted };
}

describe('a model arriving for the owner, as the engine wires it', () => {
  it('resumes the memory keeper with what it held while there was no model, and starts the bench counting down to its idle run', async () => {
    const { db, core, model, runStarted, benchCounted } = await wiredForOwner();
    await core.memoryKeeper.handle({ kind: 'run-ended', ownerId: OWNER, runId: 'run-7', agentSlug: 'koala', outcome: 'failed', reason: 'the cluster refused the deploy', ask: 'Deploy the shop.', depth: 0 });
    expect(await core.memoryKeeper.state(OWNER)).toEqual({ paused: false, held: 1, waitsForModel: NO_MODEL });

    const released = heard<void>();
    const deleteHeld = db.memory.deleteDeferredConclusion.bind(db.memory);
    db.memory.deleteDeferredConclusion = async (ownerId, id) => { await deleteHeld(ownerId, id); released.hear(); };
    model.missing = undefined;
    core.modelsChanged(OWNER);

    const run = await runStarted.promise;
    expect(run.workflowId).toBe('memory-run-run-7');
    expect(run.memo).toMatchObject({ agent: 'memory-keeper' });
    await released.promise;
    expect(await core.memoryKeeper.state(OWNER)).toEqual({ paused: false, held: 0 });
    expect(await benchCounted.promise).toEqual({ ownerId: OWNER, idleMs: 15 * 60_000 });
  });
});

describe('what the owner changes and settles, as the engine wires it', () => {
  it('starts the bench counting down to its idle run when the owner takes a tool from an agent', async () => {
    const { core, benchCounted } = await wiredForOwner();
    const koala = (await core.agentDirectory.agents(OWNER)).find((agent) => agent.slug === 'koala')!;

    expect(await core.agentDirectory.setTools(OWNER, 'koala', koala.tools.slice(1))).toBe(true);

    expect(await benchCounted.promise).toEqual({ ownerId: OWNER, idleMs: 15 * 60_000 });
  });

  it('starts the memory keeper on a conversation once what it was about is settled', async () => {
    const { db, core, model, runStarted } = await wiredForOwner();
    model.missing = undefined;
    const at = '2026-12-14T00:00:00.000Z';
    await db.engine.saveConversation({ id: 'talk-1', ownerId: OWNER, title: 'The shop', messages: [{ role: 'user', content: 'Plan the shop.', at }, { role: 'assistant', content: 'Here is the plan.', at }], createdAt: at, updatedAt: at });

    core.concluded(OWNER, 'talk-1');

    expect(await runStarted.promise).toMatchObject({ workflowId: expect.stringMatching(/^memory-.*talk-1/) as string, memo: { agent: 'memory-keeper' } });
  });
});
