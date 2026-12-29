import { describe, it, expect, vi } from 'vitest';
import { ConversationTurnService, ENDED_UNSAVED } from './ConversationTurnService.js';
import type { Conversation } from '../lib/conversations.js';
import type { TurnLogEntry } from '../lib/turn-log.js';
import { testDatabase } from '../../platform/lib/test-database.js';

const at = '2026-10-05T00:00:00.000Z';

const world = async (running: boolean | Error, log: TurnLogEntry[] = []) => {
  const db = await testDatabase();
  for (const entry of log) await db.engine.appendTurnLog(entry);
  const saved: Conversation[] = [];
  const keep = <C extends Conversation | undefined>(conversation: C): C => { if (conversation) saved.push(conversation); return conversation; };
  const service = new ConversationTurnService({
    store: { openTurn: async (turn) => keep(await db.engine.openTurn(turn)), closeTurn: async (turn) => keep(await db.engine.closeTurn(turn)) },
    log: db.engine,
    running: async () => { if (running instanceof Error) throw running; return running; },
    posted: () => undefined,
    now: () => at,
  });
  return {
    service,
    saved: () => saved,
    current: () => db.engine.getConversation('u1', 'c1'),
  };
};

describe('a conversation turn on the server', () => {
  it('is opened with the person\'s message before anything runs', async () => {
    const { service, current } = await world(true);
    await service.open({ ownerId: 'u1', conversationId: 'c1', runId: 'r1', message: 'hi' });

    expect(await current()).toMatchObject({ id: 'c1', liveTurn: { runId: 'r1' }, messages: [{ role: 'user', content: 'hi', runId: 'r1' }] });
  });

  it('is left alone while its run is going', async () => {
    const running = true;
    const { service, saved } = await world(running);
    await service.open({ ownerId: 'u1', conversationId: 'c1', runId: 'r1', message: 'hi' });
    const open = saved()[0]!;

    expect(await service.settle(open)).toBe(open);
    expect(saved()).toHaveLength(1);
  });

  it('is left open, saying why, when whether its run still goes cannot be told', async () => {
    const running = new Error('Temporal isn\'t answering since 10:02 UTC: it refused the connection (ECONNREFUSED)');
    const { service, saved, current } = await world(running);
    await service.open({ ownerId: 'u1', conversationId: 'c1', runId: 'r1', message: 'hi' });
    const open = saved()[0]!;

    expect(await service.settle(open)).toEqual({ ...open, liveTurn: { ...open.liveTurn, unknown: 'Koala can\'t tell whether this turn still runs: Temporal isn\'t answering since 10:02 UTC: it refused the connection (ECONNREFUSED)' } });
    expect(saved()).toHaveLength(1);
      expect(await current()).toMatchObject({ liveTurn: { runId: 'r1' } });
      expect(await current()).not.toHaveProperty('liveTurn.unknown');
  });

  it('is closed with what its log holds, marked interrupted, once its run is gone without saving', async () => {
    const log: TurnLogEntry[] = [{ turnId: 'r1', ownerId: 'u1', seq: 1, at, events: [
      { type: 'content', runId: 'r1', at, nodeId: 'turn', delta: 'Half an answer' },
      { type: 'tool.called', runId: 'r1', at, nodeId: 'tools', callId: 'c1', name: 'get_logs', args: '{}' },
    ] }];
    const { service, saved, current } = await world(false, log);
    await service.open({ ownerId: 'u1', conversationId: 'c1', runId: 'r1', message: 'hi' });

    const settled = (await service.settle(saved()[0]!))!;

    expect(settled.liveTurn).toBeUndefined();
    expect(settled.messages.at(-1)).toMatchObject({ role: 'assistant', runId: 'r1', content: 'Half an answer', interruptedReason: ENDED_UNSAVED, toolCalls: [{ id: 'c1', name: 'get_logs', ok: false }] });
    expect(saved().at(-1)).toEqual(settled);
    expect((await current())!.messages.at(-1)).toMatchObject({ content: 'Half an answer', interruptedReason: ENDED_UNSAVED });
    expect((await current())!.liveTurn).toBeUndefined();
  });

  it('is closed with why when its run could not start', async () => {
    const { service, current } = await world(false);
    await service.open({ ownerId: 'u1', conversationId: 'c1', runId: 'r1', message: 'hi' });
    await service.fail({ ownerId: 'u1', conversationId: 'c1', runId: 'r1' }, 'the run could not start: Temporal is down');

    expect((await current())!.liveTurn).toBeUndefined();
    expect((await current())!.messages.at(-1)).toMatchObject({ role: 'assistant', content: '', interruptedReason: 'the run could not start: Temporal is down' });
  });
});

describe('a room that people change while a turn in it opens or closes', () => {
  const room: Conversation = { id: 'c1', ownerId: 'u1', title: 'Shop', kind: 'channel', projectId: 'p1', messages: [{ id: 'm1', role: 'user', author: { kind: 'person', id: 'ann' }, content: 'first', at }], createdAt: at, updatedAt: at };
  const turn = { ownerId: 'u1', conversationId: 'c1', runId: 'r1' };

  const changedAfterARead = async (before: Conversation) => {
    const db = await testDatabase();
    await db.engine.saveConversation(before);
    const stale = (await db.engine.getConversation('u1', 'c1'))!;
    await db.engine.changeMessage('u1', 'c1', 'm1', { kind: 'react', emoji: '👍', by: 'bo' });
    await db.engine.appendMessage('u1', 'c1', { id: 'm2', role: 'user', author: { kind: 'person', id: 'bo' }, content: 'meanwhile', at });
    vi.spyOn(db.engine, 'getConversation').mockResolvedValueOnce(stale);
    const service = new ConversationTurnService({ store: db.engine, log: db.engine, running: async () => false, posted: () => undefined, now: () => at });
    const kept = async () => { vi.restoreAllMocks(); return (await db.engine.getConversation('u1', 'c1'))!; };
    return { service, stale, kept };
  };

  it('keeps what they said and their reactions as the turn opens', async () => {
    const { service, kept } = await changedAfterARead(room);
    await service.open({ ...turn, message: 'and now?' });

    const after = await kept();
    expect(after.messages.map((one) => one.content)).toEqual(['first', 'meanwhile', 'and now?']);
    expect(after.messages[0]!.reactions).toEqual([{ emoji: '👍', by: 'bo' }]);
    expect(after.liveTurn).toEqual({ runId: 'r1', startedAt: at });
  });

  it('keeps them as the turn opens on a message posted earlier', async () => {
    const { service, kept } = await changedAfterARead(room);
    await service.open({ ...turn, message: 'first', asks: at, askedBy: 'ann' });

    const after = await kept();
    expect(after.messages).toMatchObject([{ id: 'm1', runId: 'r1', reactions: [{ emoji: '👍', by: 'bo' }] }, { id: 'm2' }]);
    expect(after.messages[1]).not.toHaveProperty('runId');
  });

  it('keeps them as a turn whose run could not start is closed', async () => {
    const { service, kept } = await changedAfterARead({ ...room, liveTurn: { runId: 'r1', startedAt: at } });
    await service.fail(turn, 'the run could not start');

    const after = await kept();
    expect(after.messages).toMatchObject([{ content: 'first', reactions: [{ emoji: '👍', by: 'bo' }] }, { content: 'meanwhile' }, { role: 'assistant', interruptedReason: 'the run could not start' }]);
    expect(after.liveTurn).toBeUndefined();
  });

  it('keeps them, and the answer the run saved after all, as a turn found ended is settled', async () => {
    const { service, stale, kept } = await changedAfterARead({ ...room, liveTurn: { runId: 'r1', startedAt: at } });
    const settled = await service.settle(stale);

    expect(settled?.messages.map((one) => one.content)).toEqual(['first', 'meanwhile', '']);
    expect(await kept()).toEqual(settled);
  });
});

describe('a turn opened on someone else\'s conversation', () => {
  it('is refused, and their conversation is left as it was', async () => {
    const db = await testDatabase();
    const theirs: Conversation = { id: 'c-theirs', ownerId: 'bo', title: 'Private', messages: [{ role: 'user', content: 'my secret plans', at }], createdAt: at, updatedAt: at };
    await db.engine.saveConversation(theirs);
    const service = new ConversationTurnService({ store: db.engine, log: db.engine, running: async () => true, posted: () => undefined, now: () => at });
    await expect(service.open({ ownerId: 'eve', conversationId: 'c-theirs', runId: 'r1', message: 'overwrite it' })).rejects.toThrow('You have no conversation with that id.');
    expect(await db.engine.getConversation('bo', 'c-theirs')).toMatchObject({ ownerId: 'bo', messages: [{ content: 'my secret plans' }] });
    expect(await db.engine.getConversation('eve', 'c-theirs')).toBeUndefined();
  });
});
