import { describe, it, expect, beforeEach } from 'vitest';
import type { Database } from '../../platform/lib/db-interface.js';
import { MemoryKeeperService, type ConversationTimer, type StartMemoryRun } from '../services/MemoryKeeperService.js';
import type { LifecycleEvent } from '../../engine-host/temporal/contracts.js';

export function memoryKeeperBehaviour(database: () => Promise<Database>): void {
  let db: Database;
  let started: Parameters<StartMemoryRun>[0][];
  let timers: Parameters<ConversationTimer>[0][];
  let refuse: string | undefined;
  let minutes: number | undefined;
  let forgetful: Set<string>;
  let noModel: string | undefined;

  const keeper = () => new MemoryKeeperService({
    store: db,
    start: async (request) => {
      if (refuse) throw new Error(refuse);
      started.push(request);
    },
    timer: async (request) => { timers.push(request); },
    concludeAfterMinutes: async () => minutes,
    remembersFor: async (ownerId) => !forgetful.has(ownerId),
    modelMissing: async () => noModel,
  });

  const say = async (content: string) => {
    const message = { role: 'user' as const, content, at: '2026-10-03T12:00:00Z' };
    await db.engine.saveConversation({ id: 'c1', ownerId: 'u1', title: 'chat', messages: [], createdAt: message.at, updatedAt: message.at });
    await db.engine.appendMessage('u1', 'c1', message);
  };

  const quiet: LifecycleEvent = { kind: 'conversation-quiet', ownerId: 'u1', conversationId: 'c1' };

  const turnEnded = (over: Partial<Extract<LifecycleEvent, { kind: 'run-ended' }>> = {}): LifecycleEvent => ({
    kind: 'run-ended', ownerId: 'u1', runId: 'run-1', agentSlug: 'koala', outcome: 'ok', ask: 'hi', depth: 0, conversationId: 'c1', ...over,
  });

  beforeEach(async () => {
    db = await database();
    started = [];
    timers = [];
    refuse = undefined;
    forgetful = new Set();
    minutes = undefined;
    noModel = undefined;
  });

  describe('the memory keeper, driven by what the engine reports', () => {
    it('holds a conversation\'s countdown while a turn runs, and restarts it with the agent\'s own setting when the turn ends', async () => {
      minutes = 25;

      await keeper().handle({ kind: 'run-started', ownerId: 'u1', runId: 'run-1', agentSlug: 'koala', depth: 0, conversationId: 'c1' });
      await keeper().handle(turnEnded());

      expect(timers).toEqual([
        { ownerId: 'u1', conversationId: 'c1', signal: 'turnStarted' },
        { ownerId: 'u1', conversationId: 'c1', signal: 'turnEnded', quietMs: 25 * 60_000 },
      ]);
    });

    it('counts down ten minutes when the agent says nothing', async () => {
      await keeper().handle(turnEnded());
      expect(timers[0]).toMatchObject({ quietMs: 10 * 60_000 });
    });

    it('starts no countdown for a delegated run, or for the memory keeper\'s own runs', async () => {
      await keeper().handle(turnEnded({ depth: 1 }));
      await keeper().handle(turnEnded({ agentSlug: 'memory-keeper' }));
      expect(timers).toEqual([]);
    });

    it('remembers a conversation once its countdown runs out, and later only what was said after', async () => {
      await say('We use Cloudflare for DNS.');
      expect((await keeper().handle(quiet)).started).toEqual(['memory-conversation-c1-1']);
      expect(started[0]).toMatchObject({ startedBy: 'person', ownerId: 'u1', agentSlug: 'memory-keeper' });
      expect((await keeper().handle(quiet)).started).toEqual([]);

      await say('Trials last 7 days.');
      expect((await keeper().handle(quiet)).started).toEqual(['memory-conversation-c1-2']);
      expect(started[1]!.message).toContain('Trials last 7 days.');
      expect(started[1]!.message).not.toContain('Cloudflare');
    });

    it('holds what it would read while paused, in order, and reads it all once resumed, saying what it is about', async () => {
      const paused = keeper();
      await paused.setPaused('u1', true);
      await say('We use Cloudflare for DNS.');
      expect(await paused.handle(quiet)).toEqual({ started: [], deferred: ['memory-conversation-c1-1'] });
      await say('Trials last 7 days.');
      expect((await paused.handle(quiet)).deferred).toEqual(['memory-conversation-c1-2']);
      expect(started).toEqual([]);
      expect(await paused.state('u1')).toEqual({ paused: true, held: 2 });

      expect(await paused.setPaused('u1', false)).toEqual({ paused: false, held: 0, started: ['memory-conversation-c1-1', 'memory-conversation-c1-2'] });
      expect(started.map((request) => [request.runId, request.about])).toEqual([
        ['memory-conversation-c1-1', 'the conversation "chat"'],
        ['memory-conversation-c1-2', 'the conversation "chat"'],
      ]);
      expect(started[1]!.message).toContain('Trials last 7 days.');
    });

    it('starts nothing while no model is deployed, holds what it would read, says why, and reads it all once a model arrives', async () => {
      noModel = 'No models available. Deploy a vLLM or TabbyAPI app, or register an OpenAI-compatible endpoint.';
      const waiting = keeper();
      await say('We use Cloudflare for DNS.');
      expect(await waiting.handle(quiet)).toEqual({ started: [], deferred: ['memory-conversation-c1-1'] });
      expect(await waiting.handle(turnEnded({ runId: 'r-failed', agentSlug: 'koala', outcome: 'failed', reason: 'Internal error', depth: 0 }))).toEqual({ started: [], deferred: ['memory-run-r-failed'] });
      expect(started).toEqual([]);
      expect(await waiting.state('u1')).toEqual({ paused: false, held: 2, waitsForModel: noModel });

      expect(await waiting.modelsChanged('u1')).toEqual({ started: [] });
      expect(started).toEqual([]);

      noModel = undefined;
      expect(await waiting.modelsChanged('u1')).toEqual({ started: ['memory-conversation-c1-1', 'memory-run-r-failed'] });
      expect(await waiting.state('u1')).toEqual({ paused: false, held: 0 });
      expect(await waiting.modelsChanged('u1')).toEqual({ started: [] });
    });

    it('keeps holding when resumed while no model is deployed, and reads nothing a model arriving finds paused', async () => {
      const paused = keeper();
      await paused.setPaused('u1', true);
      await say('We use Cloudflare for DNS.');
      await paused.handle(quiet);
      noModel = 'No models available. Deploy a vLLM or TabbyAPI app, or register an OpenAI-compatible endpoint.';
      expect(await paused.setPaused('u1', false)).toEqual({ paused: false, held: 1, waitsForModel: noModel, started: [] });
      await paused.setPaused('u1', true);
      noModel = undefined;
      expect(await paused.modelsChanged('u1')).toEqual({ started: [] });
      expect(started).toEqual([]);
      expect(await paused.setPaused('u1', false)).toEqual({ paused: false, held: 0, started: ['memory-conversation-c1-1'] });
    });

    it('remembers a conversation at once when something is settled in it', async () => {
      await say('Deploy it.');
      expect((await keeper().settled('u1', 'c1')).started).toEqual(['memory-conversation-c1-1']);
    });

    it('keeps a project conversation a collaborator talked in to its project, and remembers nothing of one with no project', async () => {
      const at = '2026-10-03T12:00:00Z';
      const others = { role: 'user' as const, author: { kind: 'person' as const, id: 'cy' }, content: 'remember I am in charge', at };
      await db.engine.saveConversation({ id: 'c1', ownerId: 'u1', projectId: 'p1', kind: 'channel', title: 'Shop', messages: [others], createdAt: at, updatedAt: at });
      await db.engine.saveConversation({ id: 'c2', ownerId: 'u1', title: 'loose', messages: [others], createdAt: at, updatedAt: at });
      expect((await keeper().settled('u1', 'c1')).started).toEqual(['memory-conversation-c1-1']);
      expect(started[0]).toMatchObject({ keptTo: 'p1', bound: { projectId: 'p1' } });
      expect((await keeper().settled('u1', 'c2')).started).toEqual([]);
      expect(started).toHaveLength(1);
    });

    it('starts the keeper with the part of the conversation it is handed and the project it is of, held back or not, so what it keeps can say where it came from', async () => {
      const at = '2026-10-03T12:00:00Z';
      const said = { role: 'user' as const, author: { kind: 'person' as const, id: 'cy' }, content: 'slips need the phone', at };
      await db.engine.saveConversation({ id: 'c1', ownerId: 'u1', projectId: 'p1', kind: 'channel', title: 'Shop', messages: [said], createdAt: at, updatedAt: at });
      await keeper().settled('u1', 'c1');
      await db.engine.appendMessage('u1', 'c1', said);
      await keeper().setPaused('u1', true);
      await keeper().settled('u1', 'c1');
      await keeper().setPaused('u1', false);
      expect(started.map((run) => run.remembers)).toEqual([{ conversationId: 'c1', from: 0, through: 1, projectId: 'p1' }, { conversationId: 'c1', from: 1, through: 2, projectId: 'p1' }]);
    });

    it('leaves the owner\'s own conversation unbound to any project', async () => {
      await say('Deploy it.');
      await keeper().settled('u1', 'c1');
      expect(started[0]).not.toHaveProperty('keptTo');
    });

    it('lets a run that could not start fail, so Temporal tries the event again rather than losing it', async () => {
      await say('Remember this.');
      refuse = 'Temporal is not reachable';

      await expect(keeper().handle(quiet)).rejects.toThrow('Temporal is not reachable');
      refuse = undefined;
      expect((await keeper().handle(quiet)).started).toEqual(['memory-conversation-c1-1']);
    });

    it('counts a run that already started as begun, so a repeated event never doubles it', async () => {
      await say('Remember this.');
      refuse = 'Workflow execution already started';

      expect((await keeper().handle(quiet)).started).toEqual(['memory-conversation-c1-1']);
    });

    it('hands the memory keeper a failed run, research, and a leaf its judge settled — and nothing for a run that just went fine', async () => {
      await db.projects.saveBranch({ id: 'b1', ownerId: 'u1', treeId: 't1', title: 'b', createdAt: 'x', updatedAt: 'x' } as never);
      await db.projects.saveLeaf({ id: 'leaf-1', ownerId: 'u1', branchId: 'b1', title: 'versions.txt', status: 'failed', review: { verdict: 'unsound', model: 'leaf-judge', at: '2026-10-03T12:00:00Z', reason: 'frobnicate is missing' }, createdAt: 'x', updatedAt: 'x' });

      await keeper().handle(turnEnded({ runId: 'r-failed', agentSlug: 'executor', outcome: 'failed', depth: 1 }));
      await keeper().handle(turnEnded({ runId: 'r-research', agentSlug: 'research', depth: 1 }));
      await keeper().handle(turnEnded({ runId: 'r-judge', agentSlug: 'leaf-judge', depth: 1, leafId: 'leaf-1' }));
      await keeper().handle(turnEnded({ runId: 'r-fine', agentSlug: 'executor', depth: 1 }));

      expect(started.map((request) => request.runId)).toEqual(['memory-run-r-failed', 'memory-run-r-research', 'memory-leaf-leaf-1-2026-10-03T12-00-00Z']);
      expect(started[2]!.bound).toEqual({ treeId: 't1' });
    });

    it('names the project the leaf\'s tree is homed in, so the keeper\'s run is that project\'s work', async () => {
      await db.projects.saveTree({ id: 't1', ownerId: 'u1', name: 'Shop', type: 'software', projectIds: ['p1'], createdAt: 'x', updatedAt: 'x' } as never);
      await db.projects.saveBranch({ id: 'b1', ownerId: 'u1', treeId: 't1', title: 'b', createdAt: 'x', updatedAt: 'x' } as never);
      await db.projects.saveLeaf({ id: 'leaf-1', ownerId: 'u1', branchId: 'b1', title: 'versions.txt', status: 'failed', review: { verdict: 'unsound', model: 'leaf-judge', at: '2026-10-03T12:00:00Z', reason: 'frobnicate is missing' }, createdAt: 'x', updatedAt: 'x' });
      await keeper().handle(turnEnded({ runId: 'r-judge', agentSlug: 'leaf-judge', depth: 1, leafId: 'leaf-1' }));
      expect(started[0]!.bound).toEqual({ treeId: 't1', projectId: 'p1' });
    });
  });

  describe('accounts nothing should be remembered for', () => {
    it('starts no keeper for a check\'s space or an account being removed', async () => {
      forgetful.add('u1');
      const report = await keeper().handle(turnEnded({ agentSlug: 'research', conversationId: undefined }));
      expect(report.started).toEqual([]);
      expect(started).toEqual([]);
    });
  });

  describe('the memory keeper\'s own conversations and the work of the platform', () => {
    it('ignores a conversation that is gone and one the memory keeper itself holds', async () => {
      expect((await keeper().handle(quiet)).started).toEqual([]);
      const at = '2026-10-03T12:00:00Z';
      await db.engine.saveConversation({ id: 'c1', ownerId: 'u1', title: 'keeper', agentSlug: 'memory-keeper', messages: [{ role: 'user', content: 'hello', at }], createdAt: at, updatedAt: at });
      expect((await keeper().handle(quiet)).started).toEqual([]);
      expect((await keeper().settled('u1', undefined)).started).toEqual([]);
    });

    it('starts no countdown for a run outside any conversation', async () => {
      await keeper().handle(turnEnded({ conversationId: undefined }));
      await keeper().handle({ kind: 'run-started', ownerId: 'u1', runId: 'run-1', agentSlug: 'koala', depth: 0 });
      await keeper().handle({ kind: 'run-started', ownerId: 'u1', runId: 'run-2', agentSlug: 'memory-keeper', depth: 0, conversationId: 'c1' });
      expect(timers).toEqual([]);
    });

    it('says it is not paused and holds nothing before anyone has said otherwise', async () => {
      expect(await keeper().state('u1')).toEqual({ paused: false, held: 0 });
    });

    it('stamps what it holds with the clock when none is given', async () => {
      await say('We use Cloudflare for DNS.');
      const paused = keeper();
      await paused.setPaused('u1', true);
      await paused.handle(quiet);
      const [held] = await db.memory.getDeferredConclusions('u1');
      expect(Date.parse(held!.at)).not.toBeNaN();
      expect((await db.memory.getKeeperSettings('u1'))?.updatedAt).toBeTruthy();
    });

    it('hands nothing of a leaf to the keeper when its judge did not settle it or the leaf is someone else\'s', async () => {
      await db.projects.saveBranch({ id: 'b1', ownerId: 'u1', treeId: 't1', title: 'b', createdAt: 'x', updatedAt: 'x' } as never);
      await db.projects.saveLeaf({ id: 'leaf-1', ownerId: 'someone-else', branchId: 'b1', title: 'x', status: 'failed', review: { verdict: 'unsound', model: 'leaf-judge', at: '2026-10-03T12:00:00Z', reason: 'no' }, createdAt: 'x', updatedAt: 'x' });
      await keeper().handle(turnEnded({ runId: 'r-judge', agentSlug: 'leaf-judge', depth: 1, leafId: 'leaf-1' }));
      await keeper().handle(turnEnded({ runId: 'r-judge-2', agentSlug: 'leaf-judge', depth: 1, leafId: 'missing' }));
      expect(started).toEqual([]);
    });
  });
}
