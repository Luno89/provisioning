import { describe, it, expect } from 'vitest';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { ConversationTurnService, ENDED_UNSAVED } from './ConversationTurnService.js';
import { closeTurn, type Conversation, openTurn } from '../lib/conversations.js';
import type { TurnLogEntry } from '../lib/turn-log.js';

const at = '2026-10-05T00:00:00.000Z';

const world = (running: boolean | Error, log: TurnLogEntry[] = [], held?: Conversation) => {
  const saved: Conversation[] = [];
  const told: string[] = [];
  let current: Conversation | undefined = held;
  const keep = (conversation: Conversation): Conversation => { current = conversation; saved.push(conversation); return conversation; };
  const service = new ConversationTurnService({
    store: {
      openTurn: async (turn) => keep(openTurn(current, turn)),
      closeTurn: async ({ runId, reply, now, ...kept }) => current && keep(closeTurn(current, runId, reply, now, kept)),
    },
    log: { getTurnLog: async (_ownerId, turnId) => log.filter((entry) => entry.turnId === turnId) },
    running: async () => { if (running instanceof Error) throw running; return running; },
    posted: (ownerId, conversationId, projectId) => { told.push([ownerId, conversationId, projectId ?? 'no project'].join(' ')); },
    now: () => at,
  });
  return { service, saved, told, current: () => current };
};

const channel: Conversation = { id: 'channel-p1', ownerId: 'ann', title: 'The shop', kind: 'channel', projectId: 'p1', messages: [], createdAt: at, updatedAt: at };

describe('who hears that a turn changed a conversation', () => {
  it('is everyone on the conversation, once a collaborator\'s ask is in it, so the owner sees the ask and follows its run', async () => {
    const { service, told } = world(true, [], channel);
    await service.open({ ownerId: 'ann', conversationId: 'channel-p1', runId: 'r1', message: '@koala does it match?', askedBy: 'bo' });

    expect(told).toEqual(['ann channel-p1 p1']);
  });

  it('is the owner alone on a conversation of no project', async () => {
    const { service, told } = world(true);
    await service.open({ ownerId: 'u1', conversationId: 'c1', runId: 'r1', message: 'hi' });

    expect(told).toEqual(['u1 c1 no project']);
  });

  it('is told again when the turn is closed because its run could not start, or ended without saving', async () => {
    const { service, told, saved } = world(false, [], channel);
    await service.open({ ownerId: 'ann', conversationId: 'channel-p1', runId: 'r1', message: 'hi', askedBy: 'bo' });
    await service.fail({ ownerId: 'ann', conversationId: 'channel-p1', runId: 'r1' }, 'the run could not start: Temporal is down');
    await service.open({ ownerId: 'ann', conversationId: 'channel-p1', runId: 'r2', message: 'again', askedBy: 'bo' });
    await service.settle(saved.at(-1)!);

    expect(told).toEqual(['ann channel-p1 p1', 'ann channel-p1 p1', 'ann channel-p1 p1', 'ann channel-p1 p1']);
  });

  it('is nobody while the turn is left as it was', async () => {
    const { service, told, saved } = world(true, [], channel);
    await service.open({ ownerId: 'ann', conversationId: 'channel-p1', runId: 'r1', message: 'hi' });
    await service.settle(saved.at(-1)!);
    await service.settle({ ...saved.at(-1)!, liveTurn: undefined });

    expect(told).toEqual(['ann channel-p1 p1']);
  });
});

describe('a conversation turn on the server', () => {
  it('is opened with the person\'s message before anything runs', async () => {
    const { service, current } = world(true);
    await service.open({ ownerId: 'u1', conversationId: 'c1', runId: 'r1', message: 'hi' });

    expect(current()).toMatchObject({ id: 'c1', liveTurn: { runId: 'r1' }, messages: [{ role: 'user', content: 'hi', runId: 'r1' }] });
  });

  it('is left alone while its run is going', async () => {
    const running = true;
    const { service, saved } = world(running);
    await service.open({ ownerId: 'u1', conversationId: 'c1', runId: 'r1', message: 'hi' });
    const open = saved[0]!;

    expect(await service.settle(open)).toBe(open);
    expect(saved).toHaveLength(1);
  });

  it('is left open, saying why, when whether its run still goes cannot be told', async () => {
    const running = new Error('Temporal isn\'t answering since 10:02 UTC: it refused the connection (ECONNREFUSED)');
    const { service, saved } = world(running);
    await service.open({ ownerId: 'u1', conversationId: 'c1', runId: 'r1', message: 'hi' });
    const open = saved[0]!;

    expect(await service.settle(open)).toEqual({ ...open, liveTurn: { ...open.liveTurn, unknown: 'Koala can\'t tell whether this turn still runs: Temporal isn\'t answering since 10:02 UTC: it refused the connection (ECONNREFUSED)' } });
    expect(saved).toHaveLength(1);
  });

  it('is closed with what its log holds, marked interrupted, once its run is gone without saving', async () => {
    const log: TurnLogEntry[] = [{ turnId: 'r1', ownerId: 'u1', seq: 1, at, events: [
      { type: 'content', runId: 'r1', at, nodeId: 'turn', delta: 'Half an answer' },
      { type: 'tool.called', runId: 'r1', at, nodeId: 'tools', callId: 'c1', name: 'get_logs', args: '{}' },
    ] }];
    const { service, saved } = world(false, log);
    await service.open({ ownerId: 'u1', conversationId: 'c1', runId: 'r1', message: 'hi' });

    const settled = (await service.settle(saved[0]!))!;

    expect(settled.liveTurn).toBeUndefined();
    expect(settled.messages.at(-1)).toMatchObject({ role: 'assistant', runId: 'r1', content: 'Half an answer', interruptedReason: ENDED_UNSAVED, toolCalls: [{ id: 'c1', name: 'get_logs', ok: false }] });
    expect(saved.at(-1)).toEqual(settled);
  });

  it('is settled as nothing, and nobody is told, when its conversation was deleted in the meantime', async () => {
    const { service, told } = world(false);
    expect(await service.settle({ ...channel, liveTurn: { runId: 'r1', startedAt: at } })).toBeUndefined();
    await service.fail({ ownerId: 'ann', conversationId: 'channel-p1', runId: 'r1' }, 'the run could not start');
    expect(told).toEqual([]);
  });

  it('is closed with why when its run could not start', async () => {
    const { service, current } = world(false);
    await service.open({ ownerId: 'u1', conversationId: 'c1', runId: 'r1', message: 'hi' });
    await service.fail({ ownerId: 'u1', conversationId: 'c1', runId: 'r1' }, 'the run could not start: Temporal is down');

    expect(current()!.liveTurn).toBeUndefined();
    expect(current()!.messages.at(-1)).toMatchObject({ role: 'assistant', content: '', interruptedReason: 'the run could not start: Temporal is down' });
  });
});

describe('a turn opened on someone else\'s conversation', () => {
  it('is refused, and their conversation is left as it was', async () => {
    const db = memoryDatabase();
    const theirs: Conversation = { id: 'c-theirs', ownerId: 'bo', title: 'Private', messages: [{ role: 'user', content: 'my secret plans', at }], createdAt: at, updatedAt: at };
    await db.engine.saveConversation(theirs);
    const told: string[] = [];
    const service = new ConversationTurnService({ store: db.engine, log: db.engine, running: async () => true, posted: (ownerId, conversationId) => { told.push(`${ownerId} ${conversationId}`); }, now: () => at });
    await expect(service.open({ ownerId: 'eve', conversationId: 'c-theirs', runId: 'r1', message: 'overwrite it' })).rejects.toThrow('You have no conversation with that id.');
    expect(await db.engine.getConversation('bo', 'c-theirs')).toMatchObject({ ownerId: 'bo', messages: [{ content: 'my secret plans' }] });
    expect(await db.engine.getConversation('eve', 'c-theirs')).toBeUndefined();
    expect(told).toEqual([]);
  });
});
