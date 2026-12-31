import { describe, expect, it } from 'vitest';
import { builtInCatalogue } from '@koala/agent-engine/procedure';
import { createConversationNodes, inMemoryConversations, type ConversationStore } from './conversation-nodes.js';
import { storesFromDatabase } from '../host.js';
import { NO_MEMORY_INDEX } from '../testing/host-fixtures.js';
import { grantsOver } from '../../engine/testing/run-grants.js';
import { noticeMessage, type ConversationMessage } from '../../engine/lib/conversations.js';
import type { Claim } from '../../platform/lib/permissions.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { ANNS_SHOP } from '../../projects/testing/collaborator.js';

const nodesOver = (store: ConversationStore) => {
  const nodes = createConversationNodes(store);
  const run = async (kind: string, runId: string, inputs: Record<string, unknown>) => nodes.find((node) => node.kind === kind)!.run({
    node: { id: kind, kind, settings: { id: 'room' }, position: { x: 0, y: 0 } },
    origin: kind,
    definition: builtInCatalogue().get(kind)!,
    inputs,
    execution: 1,
    run: {
      identity: { runId, depth: 0, agentId: 'koala', loopId: 'interactive-chat', loopVersion: '2', trigger: 'user' },
      launch: { ownerId: 'ann' }, handles: {}, inputs: {}, counters: {}, budget: {}, cleaningUp: false, emit: () => undefined,
    },
  } as never);
  return {
    load: async (runId: string) => (await run('load-conversation', runId, {})).outputs as { messages: { content: string }[]; history: { base: number; ends: number[] } },
    save: (runId: string, inputs: Record<string, unknown>) => run('save-conversation', runId, inputs),
  };
};

const reply = (content: string) => ({ id: 'turn#1', content, thinking: '', finishReason: 'stop', toolCalls: [] });

const keptBy = { 'a run\'s own memory': () => inMemoryConversations(), 'the person\'s records': () => storesFromDatabase(memoryDatabase(), NO_MEMORY_INDEX).conversations };

describe.each(Object.entries(keptBy))('a turn kept in %s', (_where, make) => {
  it('that nobody\'s message began opens a conversation of its own holding only the answer, and is theirs alone', async () => {
    const store = make();
    expect(await nodesOver(store).save('r1', { reply: reply('the nightly check is green') })).toMatchObject({ exit: 'saved', outputs: { conversation: 'room' } });
    const kept = await store.get('ann', 'room');
    expect(kept).toMatchObject({ id: 'room', ownerId: 'ann' });
    expect(kept!.messages.map((message) => [message.role, message.content])).toEqual([['assistant', 'the nightly check is green']]);
    expect(await store.get('bo', 'room')).toBeUndefined();
  });

  it('that a person\'s message began holds what they asked and what it answered, and the next turn hears both', async () => {
    const store = make();
    await nodesOver(store).save('r1', { asked: 'is it green?', reply: reply('it is') });
    expect((await nodesOver(store).load('r2')).messages.map((message) => message.content)).toEqual(['is it green?', 'it is']);
  });
});

describe('what a room\'s turn hears of builds, by what the person asking may see', () => {
  const preview = noticeMessage({ key: 'p', kind: 'preview-ready', text: 'A preview of abcdef12 is ready.', refs: {}, actions: [] }, 't');
  const asked: ConversationMessage = { role: 'user', content: 'is the footer done?', at: 't', author: { kind: 'person', id: 'ann' } };

  const roomAskedBy = async (claim: Claim) => {
    const db = memoryDatabase();
    await db.projects.saveProject(ANNS_SHOP);
    await db.engine.saveConversation({ id: 'room', ownerId: 'ann', projectId: ANNS_SHOP.id, kind: 'channel', title: 'Shop', messages: [preview, asked], createdAt: 't', updatedAt: 't' });
    await grantsOver(db.engine).issue({ ownerId: 'ann', runId: 'r1', principal: { kind: 'person', id: 'bo', claims: [{ role: 'person' }, claim] }, startedBy: 'person' });
    const turn = nodesOver(storesFromDatabase(db, NO_MEMORY_INDEX).conversations);
    const heard = await turn.load('r1');
    await turn.save('r1', { asked: 'and now?', reply: reply('soon'), compaction: { summary: 'the footer was asked about', through: heard.history.ends.at(-1) }, history: heard.history });
    return { heard: heard.messages.map((message) => message.content).join('\n'), kept: (await db.engine.getConversation('ann', 'room'))! };
  };

  it('tells a collaborator who sees builds of the preview, and marks its answer and its summary as made from builds', async () => {
    const { heard, kept } = await roomAskedBy({ role: 'collaborator', project: ANNS_SHOP.id });
    expect(heard).toContain('A preview of abcdef12 is ready.');
    expect(kept.messages.at(-1)).toMatchObject({ content: 'soon', aboutBuilds: true });
    expect(kept.compaction).toEqual({ summary: 'the footer was asked about', through: 2 });
  });

  it('keeps the preview from a collaborator whose role was denied builds, and marks nothing as made from them', async () => {
    const { heard, kept } = await roomAskedBy({ role: 'collaborator', project: ANNS_SHOP.id, minus: ['see-builds'] });
    expect(heard).toContain('is the footer done?');
    expect(heard).not.toContain('abcdef12');
    expect(kept.messages.at(-1)).not.toHaveProperty('aboutBuilds');
    expect(kept.compaction).toEqual({ summary: 'the footer was asked about', through: 2, withoutBuilds: true });
  });

  it('hears nothing of builds in a turn no grant was given to', async () => {
    const db = memoryDatabase();
    await db.engine.saveConversation({ id: 'room', ownerId: 'ann', title: 'Shop', messages: [preview, asked], createdAt: 't', updatedAt: 't' });
    const { messages } = await nodesOver(storesFromDatabase(db, NO_MEMORY_INDEX).conversations).load('never-granted');
    expect(messages.map((message) => message.content)).toEqual(['is the footer done?']);
  });
});
