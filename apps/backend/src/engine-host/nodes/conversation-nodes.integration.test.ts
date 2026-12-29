import { describe, it, expect, vi } from 'vitest';
import { NO_MEMORY_INDEX } from '../testing/host-fixtures.js';
import { builtInCatalogue, NOT_RUN_CALL, REFUSED_CALL } from '@koala/agent-engine/procedure';
import { asChatMessages, asStoredToolCalls, asStoredToolCallsMany, createConversationNodes, inMemoryConversations, loadedMessages, storedCompaction } from './conversation-nodes.js';
import { COMPACTION_PREFIX } from '@koala/agent-engine/procedure';
import type { ConversationStore } from './conversation-nodes.js';
import { storesFromDatabase } from '../host.js';
import { testDatabase } from '../../platform/lib/test-database.js';
import type { Conversation, ConversationMessage } from '../../engine/lib/conversations.js';
import { NoNoteToAskError, NOTICE_PREFIX, openTurn } from '../../engine/lib/conversations.js';

const noMemoryIndex = NO_MEMORY_INDEX;

const said = (over: Partial<ConversationMessage> & Pick<ConversationMessage, 'role' | 'content'>): ConversationMessage => ({
  at: '2026-09-20T00:00:00.000Z',
  ...over,
});

const reply = (over: Partial<Parameters<typeof asStoredToolCalls>[0]> = {}) => ({
  id: 'turn#1',
  content: 'three of them',
  thinking: 'let me count',
  finishReason: 'stop',
  toolCalls: [],
  ...over,
});

function store(seed: Conversation[] = []) {
  const rows = [...seed];
  return { rows, kept: inMemoryConversations(rows) };
}

const run = (over: Record<string, unknown> = {}) => ({
  identity: { runId: 'r', depth: 0, agentId: 'koala', loopId: 'interactive-chat', loopVersion: '2', trigger: 'user' as const },
  launch: { ownerId: 'user-1' },
  handles: {},
  inputs: {},
  counters: {} as never,
  budget: {},
  cleaningUp: false,
  emit: () => undefined,
  ...over,
});

const request = (kind: string, inputs: Record<string, unknown>, settings: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  node: { id: kind, kind, settings, position: [0, 0] as never },
  origin: kind,
  definition: builtInCatalogue().get(kind)!,
  inputs,
  execution: 1,
  run: run(over),
}) as never;

const nodes = (kept: ConversationStore) => {
  const made = createConversationNodes(kept);
  return {
    load: made.find((one) => one.kind === 'load-conversation')!,
    save: made.find((one) => one.kind === 'save-conversation')!,
  };
};

describe('turning a stored conversation into messages for the model', () => {
  it('keeps what was said, oldest first', () => {
    expect(asChatMessages([
      said({ role: 'user', content: 'hello' }),
      said({ role: 'assistant', content: 'hello back' }),
    ])).toEqual([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hello back' },
    ]);
  });

  it('drops a message with nothing in it, so an empty salvage does not confuse the model', () => {
    expect(asChatMessages([
      said({ role: 'user', content: 'hello' }),
      said({ role: 'assistant', content: '   ' }),
    ])).toEqual([{ role: 'user', content: 'hello' }]);
  });
});

describe('recording what the tools did', () => {
  it('answers each call with its own result', () => {
    const calls = asStoredToolCalls(
      reply({ toolCalls: [{ id: 'c1', name: 'json_query', arguments: '{}' }] }) as never,
      [{ forReply: 'turn#1', callId: 'c1', name: 'json_query', ok: true, content: '3' }] as never,
    );

    expect(calls).toEqual([{ id: 'c1', name: 'json_query', args: '{}', ok: true, digest: '3' }]);
  });

  it('keeps what a call made with it, so the link outlasts the turn', () => {
    const findings = { kind: 'file', workspace: 'conversation-c1', path: 'research/r1/findings.md' };
    const calls = asStoredToolCalls(
      reply({ toolCalls: [{ id: 'c1', name: 'research', arguments: '{}' }] }) as never,
      [{ forReply: 'turn#1', callId: 'c1', name: 'research', ok: true, content: 'found it', artifacts: [findings] }] as never,
    );

    expect(calls).toEqual([{ id: 'c1', name: 'research', args: '{}', ok: true, digest: 'found it', artifacts: [findings] }]);
  });

  it('keeps what a hand-off\'s run did with its call, so the steps outlast the turn', () => {
    const child = { runId: 'run-1-research-1', agentId: 'research', outcome: 'ok', steps: [{ callId: 'x', name: 'search_web', ok: true, digest: '3 results' }] };
    const calls = asStoredToolCalls(
      reply({ toolCalls: [{ id: 'c1', name: 'research', arguments: '{}' }] }) as never,
      [{ forReply: 'turn#1', callId: 'c1', name: 'research', ok: true, content: 'found it', child }] as never,
    );

    expect(calls).toEqual([{ id: 'c1', name: 'research', args: '{}', ok: true, digest: 'found it', child }]);
  });

  it('records a call that never came back as not ok', () => {
    const calls = asStoredToolCalls(
      reply({ toolCalls: [{ id: 'c9', name: 'read_file', arguments: '{}' }] }) as never,
      [] as never,
    );

    expect(calls[0]).toMatchObject({ id: 'c9', ok: false, digest: NOT_RUN_CALL });
  });

  it('records a refused call with the refusal explanation, not an empty failure', () => {
    const calls = asStoredToolCalls(
      reply({ toolCalls: [{ id: 'cr1', name: 'json_query', arguments: '{}' }] }) as never,
      [{ forReply: 'turn#1', callId: 'cr1', name: 'json_query', ok: false, content: REFUSED_CALL, digest: REFUSED_CALL }] as never,
    );

    expect(calls[0]).toMatchObject({ id: 'cr1', ok: false, digest: REFUSED_CALL });
  });

  it('unions the calls of a multi-round turn, each answered by its own round\u2019s result', () => {
    const first = reply({ id: 'turn#1', content: '', toolCalls: [{ id: 'c1', name: 'json_query', arguments: '{}' }] }) as never;
    const second = reply({ id: 'turn#2', content: '', toolCalls: [{ id: 'c2', name: 'json_query', arguments: '{}' }] }) as never;
    const calls = asStoredToolCallsMany(
      [first, second, reply({ id: 'turn#3', content: 'the tail' }) as never],
      [
        { forReply: 'turn#1', callId: 'c1', name: 'json_query', ok: false, content: REFUSED_CALL, digest: REFUSED_CALL },
        { forReply: 'turn#2', callId: 'c2', name: 'json_query', ok: true, content: '3', digest: '3' },
      ] as never,
    );

    expect(calls.map((call) => [call.id, call.ok])).toEqual([['c1', false], ['c2', true]]);
    expect(calls[0]!.digest).toBe(REFUSED_CALL);
    expect(calls[1]!.digest).toBe('3');
  });

  it('records the latest round\u2019s own calls too, so a turn cut short keeps them', () => {
    const calls = asStoredToolCallsMany(
      [reply({ id: 'turn#3', content: 'was in the middle', toolCalls: [{ id: 'c3', name: 'read_file', arguments: '{}' }] }) as never],
      [] as never,
    );

    expect(calls).toEqual([expect.objectContaining({ id: 'c3', ok: false, digest: NOT_RUN_CALL })]);
  });
});

describe('loading a conversation into a run', () => {
  it('hands back what was said before', async () => {
    const { kept } = store([{
      id: 'c-1', ownerId: 'user-1', title: 'Counting', createdAt: 'x', updatedAt: 'x',
      messages: [said({ role: 'user', content: 'how many?' })],
    } as Conversation]);

    const outcome = await nodes(kept).load.run(request('load-conversation', { values: { conversationId: 'c-1' } }, { id: '{{values.conversationId}}' })) as { outputs: Record<string, unknown> };

    expect(outcome.outputs.found).toBe(true);
    expect(outcome.outputs.messages).toEqual([{ role: 'user', content: 'how many?' }]);
  });

  it('keeps a run with no conversation under its own run id, so its turn is still saved and found again', async () => {
    const { kept } = store();
    const asked = request('save-conversation', { values: {}, asked: 'alone?', reply: reply() }, { id: '{{values.conversationId}}' });
    await nodes(kept).save.run(asked);
    const again = await nodes(kept).load.run(request('load-conversation', { values: {} }, { id: '{{values.conversationId}}' })) as { outputs: Record<string, unknown> };
    expect(again.outputs.found).toBe(true);
    expect(await kept.get('user-1', 'r')).toBeDefined();
  });

  it('starts empty when there is nothing stored yet, rather than failing', async () => {
    const { kept } = store();

    const outcome = await nodes(kept).load.run(request('load-conversation', { values: { conversationId: 'fresh' } }, { id: '{{values.conversationId}}' })) as { outputs: Record<string, unknown> };

    expect(outcome.outputs).toEqual({ messages: [], found: false, history: { base: 0, ends: [] }, sessions: {} });
  });

  it('will not read another owner’s conversation', async () => {
    const { kept } = store([{
      id: 'c-1', ownerId: 'somebody-else', title: 'Theirs', createdAt: 'x', updatedAt: 'x',
      messages: [said({ role: 'user', content: 'private' })],
    } as Conversation]);

    const outcome = await nodes(kept).load.run(request('load-conversation', { values: { conversationId: 'c-1' } }, { id: '{{values.conversationId}}' })) as { outputs: Record<string, unknown> };

    expect(outcome.outputs).toEqual({ messages: [], found: false, history: { base: 0, ends: [] }, sessions: {} });
  });
});

describe('a turn opened before its run and closed by it', () => {
  const opened = (): Conversation => openTurn({ id: 'c-1', ownerId: 'user-1', title: 'Counting', createdAt: 'x', updatedAt: 'x', messages: [said({ role: 'user', content: 'earlier' })] }, { ownerId: 'user-1', conversationId: 'c-1', runId: 'r', message: 'and now?', now: 'then' });

  it('opens by saving the person\'s message with its run and marking the turn under way, once', () => {
    const turn = opened();
    expect(turn.messages.map((one) => [one.role, one.content, one.runId])).toEqual([['user', 'earlier', undefined], ['user', 'and now?', 'r']]);
    expect(turn.liveTurn).toEqual({ runId: 'r', startedAt: 'then' });
    expect(openTurn(turn, { ownerId: 'user-1', conversationId: 'c-1', runId: 'r', message: 'and now?', now: 'later' })).toBe(turn);
  });

  it('loads the thread without the message its own run is answering, which the opening already carries', async () => {
    const { kept } = store([opened()]);

    const outcome = await nodes(kept).load.run(request('load-conversation', { values: { conversationId: 'c-1' } }, { id: '{{values.conversationId}}' })) as { outputs: { messages: { content: string }[]; history: { ends: number[] } } };

    expect(outcome.outputs.messages.map((one) => one.content)).toEqual(['earlier']);
    expect(outcome.outputs.history.ends).toEqual([1, 1]);
    expect(loadedMessages(opened(), 'another-run').messages.map((one) => one.content)).toEqual(['earlier', 'and now?']);
    const { liveTurn: _answered, ...closed } = opened();
    expect(loadedMessages(closed, 'r').messages.map((one) => one.content)).toEqual(['earlier', 'and now?']);
  });

  it('answers a message posted earlier in place, rather than saying it again', () => {
    const posted = { id: 'c-1', ownerId: 'user-1', title: 'Shop', createdAt: 'x', updatedAt: 'x', messages: [
      said({ role: 'user', content: 'a note', at: 'noted' }),
      said({ role: 'notice', content: 'a preview is ready' }),
    ] } as Conversation;

    const turn = openTurn(posted, { ownerId: 'user-1', conversationId: 'c-1', runId: 'r', message: 'a note', now: 'then', asks: 'noted' });

    expect(turn.messages.map((one) => [one.role, one.content, one.runId])).toEqual([['user', 'a note', 'r'], ['notice', 'a preview is ready', undefined]]);
    expect(turn.liveTurn).toEqual({ runId: 'r', startedAt: 'then' });
    expect(loadedMessages(turn, 'r').messages.map((one) => one.content)).toEqual([`${NOTICE_PREFIX}a preview is ready`]);
  });

  it('says who wrote each message in a channel, and which posts were not to Koala, so it reads them as the discussion rather than requests', async () => {
    const channel = { id: 'channel-p', ownerId: 'user-1', title: 'Shop', kind: 'channel', createdAt: 'x', updatedAt: 'x', messages: [
      said({ role: 'user', author: { kind: 'person', id: 'user-1' }, content: 'we need e2e tests', at: 'one' }),
      said({ role: 'user', author: { kind: 'person', id: 'user-2' }, content: 'agreed', at: 'two' }),
      said({ role: 'user', author: { kind: 'person', id: 'user-1' }, content: '@koala what is live?', at: 'three', runId: 'earlier' }),
      said({ role: 'assistant', content: 'slot a', at: 'four', runId: 'earlier' }),
      said({ role: 'notice', author: { kind: 'platform' }, content: 'a preview is ready', at: 'five' }),
    ] } as Conversation;
    const { kept } = store([channel]);
    const asked: string[][] = [];
    const named: ConversationStore = { ...kept, names: async (ids) => { asked.push([...ids]); return { 'user-1': 'bo@example.com' }; } };

    const outcome = await nodes(named).load.run(request('load-conversation', { values: { conversationId: 'channel-p' } }, { id: '{{values.conversationId}}' })) as { outputs: { messages: { content: string }[] } };

    expect(asked).toEqual([['user-1', 'user-2']]);
    expect(outcome.outputs.messages.map((one) => one.content)).toEqual([
      'bo@example.com posted, not to you: we need e2e tests',
      'Someone posted, not to you: agreed',
      'bo@example.com: @koala what is live?',
      'slot a',
      `${NOTICE_PREFIX}a preview is ready`,
    ]);
    expect(loadedMessages({ ...channel, kind: undefined }).messages[0]!.content).toBe('we need e2e tests');
    expect(loadedMessages({ ...channel, kind: 'item' }, undefined, { 'user-1': 'bo@example.com' }).messages[0]!.content).toBe('bo@example.com: we need e2e tests');
  });

  it('refuses to answer a posted message that is not there, was already asked about, or says something else', () => {
    const asked = openTurn({ id: 'c-1', ownerId: 'user-1', title: 'Shop', createdAt: 'x', updatedAt: 'x', messages: [said({ role: 'user', content: 'a note', at: 'noted' })] } as Conversation, { ownerId: 'user-1', conversationId: 'c-1', runId: 'r', message: 'a note', now: 'then', asks: 'noted' });
    const again = { ownerId: 'user-1', conversationId: 'c-1', runId: 'r2', now: 'later' };

    expect(() => openTurn(asked, { ...again, message: 'a note', asks: 'noted' })).toThrow(NoNoteToAskError);
    expect(() => openTurn(asked, { ...again, message: 'a note', asks: 'never' })).toThrow(NoNoteToAskError);
    expect(() => openTurn({ ...asked, messages: [said({ role: 'user', content: 'a note', at: 'noted' })] }, { ...again, message: 'something else', asks: 'noted' })).toThrow(NoNoteToAskError);
  });

  it('opens a conversation that does not exist yet, named after the message', () => {
    expect(openTurn(undefined, { ownerId: 'user-1', conversationId: 'c-new', runId: 'r', message: 'how many?', now: 'then' })).toMatchObject({ id: 'c-new', title: 'how many?', liveTurn: { runId: 'r' } });
  });

  it('closes with the reply alone when the run saves, and clears the turn', async () => {
    const { rows, kept } = store([opened()]);

    await nodes(kept).save.run(request('save-conversation', { values: { conversationId: 'c-1' }, asked: 'and now?', reply: reply() }, { id: '{{values.conversationId}}' }));

    expect(rows[0]!.messages.map((one) => [one.role, one.content, one.runId])).toEqual([['user', 'earlier', undefined], ['user', 'and now?', 'r'], ['assistant', 'three of them', 'r']]);
    expect(rows[0]!.liveTurn).toBeUndefined();
  });

  it('keeps an agent\'s session on a machine with the conversation, and hands it back on the next load', async () => {
    const { rows, kept } = store([{ ...opened(), machineSessions: { 'd1:gemini': 'old' } }]);

    await nodes(kept).save.run(request('save-conversation', { values: { conversationId: 'c-1' }, asked: 'and now?', reply: reply(), session: { key: 'd1:antigravity', id: 'sess-7' } }, { id: '{{values.conversationId}}' }));
    expect(rows[0]!.machineSessions).toEqual({ 'd1:gemini': 'old', 'd1:antigravity': 'sess-7' });

    const loaded = await nodes(kept).load.run(request('load-conversation', { values: { conversationId: 'c-1' } }, { id: '{{values.conversationId}}' }, { launch: { ownerId: 'user-1' } })) as { outputs: Record<string, unknown> };
    expect(loaded.outputs.sessions).toEqual({ 'd1:gemini': 'old', 'd1:antigravity': 'sess-7' });
  });

  it('saves the reply once however often the save is retried, and leaves another run\'s turn under way', async () => {
    const turn = { ...opened(), liveTurn: { runId: 'r-later', startedAt: 'later' } };
    const { rows, kept } = store([turn]);
    const save = () => nodes(kept).save.run(request('save-conversation', { values: { conversationId: 'c-1' }, asked: 'and now?', reply: reply() }, { id: '{{values.conversationId}}' }));

    await save();
    await save();

    expect(rows[0]!.messages.filter((one) => one.role === 'assistant')).toHaveLength(1);
    expect(rows[0]!.liveTurn).toEqual({ runId: 'r-later', startedAt: 'later' });
  });

  it('says why a turn stopped instead of saving an empty reply', async () => {
    const { rows, kept } = store([opened()]);

    await nodes(kept).save.run(request(
      'save-conversation',
      { values: { conversationId: 'c-1' }, asked: 'and now?', reply: reply({ content: '', toolCalls: [{ id: 'c1', name: 'get_logs', arguments: '{}' }] }) },
      { id: '{{values.conversationId}}' },
      { cleaningUp: true, ending: { outcome: 'failed', reason: '3 tool calls failed in a row' } },
    ));

    expect(rows[0]!.messages.at(-1)).toMatchObject({ role: 'assistant', content: '', interruptedReason: '3 tool calls failed in a row', runId: 'r' });
  });
});

describe('saving a turn onto a conversation', () => {
  const saving = (inputs: Record<string, unknown>, settings: Record<string, unknown> = { id: '{{values.conversationId}}' }) =>
    request('save-conversation', inputs, settings);

  it('creates one that does not exist, named after what was asked', async () => {
    const { rows, kept } = store();

    const outcome = await nodes(kept).save.run(saving({
      values: { conversationId: 'c-new' },
      asked: 'how many items are done?',
      reply: reply(),
    })) as { exit: string };

    expect(outcome.exit).toBe('saved');
    expect(rows[0]).toMatchObject({ id: 'c-new', ownerId: 'user-1', title: 'how many items are done?' });
    expect(rows[0]!.messages.map((one) => [one.role, one.content])).toEqual([
      ['user', 'how many items are done?'],
      ['assistant', 'three of them'],
    ]);
  });

  it('appends to one that exists, keeping what was already there', async () => {
    const { rows, kept } = store([{
      id: 'c-1', ownerId: 'user-1', title: 'Counting', createdAt: 'x', updatedAt: 'x',
      messages: [said({ role: 'user', content: 'earlier' })],
    } as Conversation]);

    await nodes(kept).save.run(saving({ values: { conversationId: 'c-1' }, asked: 'and now?', reply: reply() }));

    expect(rows[0]!.messages.map((one) => one.content)).toEqual(['earlier', 'and now?', 'three of them']);
    expect(rows[0]!.title).toBe('Counting');
  });

  it('preserves chat-owned fields the run does not rewrite (pinned model, agent slug)', async () => {
    const { rows, kept } = store([{
      id: 'c-picks', ownerId: 'user-1', title: 'Picked', createdAt: 'x', updatedAt: 'x',
      modelId: 'heron-70b', agentSlug: 'heron',
      messages: [said({ role: 'user', content: 'earlier' })],
    } as Conversation]);

    await nodes(kept).save.run(saving({ values: { conversationId: 'c-picks' }, asked: 'again?', reply: reply() }));

    const after = rows.find((one) => one.id === 'c-picks')!;
    expect(after.modelId).toBe('heron-70b');
    expect(after.agentSlug).toBe('heron');
    expect(after.messages.map((one) => one.content)).toEqual(['earlier', 'again?', 'three of them']);
  });

  it('keeps the thinking and the tool calls alongside the answer', async () => {
    const { rows, kept } = store();

    await nodes(kept).save.run(saving({
      values: { conversationId: 'c-2' },
      asked: 'count them',
      reply: reply({ toolCalls: [{ id: 'c1', name: 'json_query', arguments: '{}' }] }),
      results: [[{ forReply: 'turn#1', callId: 'c1', name: 'json_query', ok: true, content: '3' }]],
    }));

    const assistant = rows[0]!.messages[1]!;
    expect(assistant.reasoning).toBe('let me count');
    expect(assistant.toolCalls).toEqual([{ id: 'c1', name: 'json_query', args: '{}', ok: true, digest: '3' }]);
  });

  it('falls back to the run when it was told no conversation, so the turn still lands somewhere', async () => {
    const { rows, kept } = store();

    const outcome = await nodes(kept).save.run(saving({ values: {}, asked: 'hello', reply: reply() })) as { exit: string };

    expect(outcome.exit).toBe('saved');
    expect(rows[0]).toMatchObject({ id: 'r', ownerId: 'user-1' });
  });

  it('reads back from the same fallback, so a run started twice carries on', async () => {
    const { kept } = store();

    await nodes(kept).save.run(saving({ values: {}, asked: 'hello', reply: reply() }));
    const loaded = await nodes(kept).load.run(request('load-conversation', { values: {} }, { id: '{{values.conversationId}}' })) as { outputs: Record<string, unknown> };

    expect(loaded.outputs.found).toBe(true);
    expect((loaded.outputs.messages as unknown[]).length).toBe(2);
  });

  it('does not append the turn twice when the host retries the save after it already landed', async () => {
    const { rows, kept } = store([{
      id: 'c-1', ownerId: 'user-1', title: 'Counting', createdAt: 'x', updatedAt: 'x',
      messages: [
        said({ role: 'user', content: 'and now?' }),
        said({ role: 'assistant', content: 'three of them' }),
      ],
    } as Conversation]);

    const outcome = await nodes(kept).save.run(saving({ values: { conversationId: 'c-1' }, asked: 'and now?', reply: reply() })) as { exit: string };

    expect(outcome.exit).toBe('saved');
    expect(rows[0]!.messages.map((one) => one.content)).toEqual(['and now?', 'three of them']);
  });

  it('still appends the next turn when the conversation carries on', async () => {
    const { rows, kept } = store([{
      id: 'c-1', ownerId: 'user-1', title: 'Counting', createdAt: 'x', updatedAt: 'x',
      messages: [
        said({ role: 'user', content: 'and now?' }),
        said({ role: 'assistant', content: 'three of them' }),
      ],
    } as Conversation]);

    await nodes(kept).save.run(saving({ values: { conversationId: 'c-1' }, asked: 'and again?', reply: reply({ content: 'two now' }) }));

    expect(rows[0]!.messages.map((one) => one.content)).toEqual(['and now?', 'three of them', 'and again?', 'two now']);
  });

  it('does not double a salvage that asked nothing', async () => {
    const { rows, kept } = store([{
      id: 'c-1', ownerId: 'user-1', title: 'T', createdAt: 'x', updatedAt: 'x',
      messages: [said({ role: 'assistant', content: 'three of them' })],
    } as Conversation]);

    await nodes(kept).save.run(saving({ values: { conversationId: 'c-1' }, asked: '', reply: reply() }));

    expect(rows[0]!.messages).toHaveLength(1);
  });

  it('saves the calls made in the middle of a multi-round turn, refused or not', async () => {
    const { rows, kept } = store();

    await nodes(kept).save.run(saving({
      values: { conversationId: 'c-multi' },
      asked: 'run the thing',
      reply: reply({ id: 'turn#2', content: 'it ran fine' }),
      rounds: [
        {
          reply: reply({ id: 'turn#1', content: '', toolCalls: [{ id: 'c1', name: 'json_query', arguments: '{}' }] }),
          results: [{ forReply: 'turn#1', callId: 'c1', name: 'json_query', ok: false, content: REFUSED_CALL }],
        },
      ],
    }));

    const assistant = rows[0]!.messages[1]!;
    expect(assistant.content).toBe('it ran fine');
    expect(assistant.toolCalls).toEqual([{ id: 'c1', name: 'json_query', args: '{}', ok: false, digest: REFUSED_CALL }]);
  });

  it('keeps the newest rounds\u2019 calls alongside an older round\u2019s refusal', async () => {
    const { rows, kept } = store();

    await nodes(kept).save.run(saving({
      values: { conversationId: 'c-mix' },
      asked: 'count them again',
      reply: reply({ id: 'turn#3', content: 'counts done' }),
      results: [[{ forReply: 'turn#2', callId: 'c2', name: 'json_query', ok: true, content: '3' }]],
      rounds: [
        {
          reply: reply({ id: 'turn#1', content: '', toolCalls: [{ id: 'c1', name: 'json_query', arguments: '{}' }] }),
          results: [{ forReply: 'turn#1', callId: 'c1', name: 'json_query', ok: false, content: REFUSED_CALL }],
        },
        {
          reply: reply({ id: 'turn#2', content: '', toolCalls: [{ id: 'c2', name: 'json_query', arguments: '{}' }] }),
          results: [],
        },
      ],
    }));

    expect(rows[0]!.messages[1]!.toolCalls).toEqual([
      { id: 'c1', name: 'json_query', args: '{}', ok: false, digest: REFUSED_CALL },
      { id: 'c2', name: 'json_query', args: '{}', ok: true, digest: '3' },
    ]);
  });
});

describe('the store a run reads conversations from', () => {
  it('marks the save as safe to retry, since a repeated save now finds the turn written', () => {
    expect(builtInCatalogue().get('save-conversation')!.idempotent).toBe(true);
  });

  it('reads one conversation by owner and id, without listing the collection', async () => {
    const db = await testDatabase();
    await db.engine.saveConversation({ id: 'c-1', ownerId: 'user-1', title: 'Counting', createdAt: 'x', updatedAt: 'x', messages: [] } as Conversation);
    await db.engine.saveConversation({ id: 'c-2', ownerId: 'someone-else', title: 'Theirs', createdAt: 'x', updatedAt: 'x', messages: [] } as Conversation);
    const listed = vi.spyOn(db.engine, 'getConversations');

    const stores = storesFromDatabase(db, noMemoryIndex);

    expect(await stores.conversations.get('user-1', 'c-1')).toMatchObject({ id: 'c-1', ownerId: 'user-1' });
    expect(await stores.conversations.get('user-1', 'c-2')).toBeUndefined();
    expect(await stores.conversations.get('someone-else', 'c-1')).toBeUndefined();
    expect(await stores.conversations.get('user-1', 'nope')).toBeUndefined();
    expect(listed).not.toHaveBeenCalled();
  });

  it('gives a turn the room\'s build notices only when the one who asked may see the project\'s builds, by the grant their run started with', async () => {
    const db = await testDatabase();
    const room = { id: 'channel-p1', ownerId: 'ann', kind: 'channel', projectId: 'p1', title: 'Shop', createdAt: 'x', updatedAt: 'x', messages: [
      said({ role: 'user', author: { kind: 'person', id: 'ann' }, content: 'shipping today' }),
      said({ role: 'notice', author: { kind: 'platform' }, content: 'abcdef12 is live.', notice: { key: 'k', kind: 'release-live', text: 'abcdef12 is live.', refs: { projectId: 'p1' }, actions: [] } }),
    ] } as Conversation;
    await db.engine.saveConversation(room);
    await db.projects.saveProjectInfo({ id: 'p1', name: 'Shop', ownerId: 'ann', appType: 'local', createdAt: 'x', roles: [{ id: 'collaborator', name: 'Collaborator', actions: ['message', 'ask', 'work', 'see-builds'], default: true }, { id: 'reviewer', name: 'Reviewer', actions: ['message', 'ask'] }] });
    const granted = (runId: string, id: string, share?: { as: string }) => db.engine.saveRunGrant({
      id: `grant-${runId}`, ownerId: 'ann', personId: id, runId, scope: { conversationId: room.id }, startedBy: 'person', state: 'live', issuedAt: 'x',
      principal: { kind: 'person', id, claims: [{ role: 'person' }, ...(id === 'ann' ? [] : [{ role: 'collaborator' as const, project: 'p1', ...share }])] },
    });
    await granted('by-owner', 'ann');
    await granted('by-collaborator', 'bo');
    await granted('by-reviewer', 'cy', { as: 'reviewer' });

    const { load } = nodes(storesFromDatabase(db, noMemoryIndex).conversations);
    const heardBy = async (runId: string): Promise<string[]> => {
      const outcome = await load.run(request('load-conversation', { values: { conversationId: room.id } }, { id: '{{values.conversationId}}' }, { identity: { ...run().identity, runId }, launch: { ownerId: 'ann' } })) as { outputs: { messages: { content: string }[] } };
      return outcome.outputs.messages.map((one) => one.content);
    };

    const all = ['Someone posted, not to you: shipping today', `${NOTICE_PREFIX}abcdef12 is live.`];
    expect(await heardBy('by-owner')).toEqual(all);
    expect(await heardBy('by-collaborator')).toEqual(all);
    expect(await heardBy('by-reviewer')).toEqual(['Someone posted, not to you: shipping today']);
    expect(await heardBy('a-run-with-no-grant')).toEqual(['Someone posted, not to you: shipping today']);
    expect(await Promise.all(['by-owner', 'by-collaborator', 'by-reviewer'].map((runId) => db.engine.turnAboutBuilds(runId))), 'a turn that was told of builds is about them').toEqual([true, true, false]);
  });

  it('says of a summary that covers build notices whether it was made without them, and marks the answer of a turn that heard them', async () => {
    const db = await testDatabase();
    const live = said({ role: 'notice', author: { kind: 'platform' }, content: 'abcdef12 is live.', notice: { key: 'k', kind: 'release-live', text: 'abcdef12 is live.', refs: { projectId: 'p1' }, actions: [] } });
    const kept = storesFromDatabase(db, noMemoryIndex).conversations;
    const savedAs = async (runId: string, heard: boolean): Promise<Conversation> => {
      const id = `channel-${runId}`;
      await db.engine.saveConversation({ id, ownerId: 'user-1', kind: 'channel', projectId: 'p1', title: 'Shop', createdAt: 'x', updatedAt: 'x', messages: [said({ role: 'user', author: { kind: 'person', id: 'ann' }, content: 'shipping today' }), live] });
      await db.engine.saveRunGrant({ id: `grant-${runId}`, ownerId: 'user-1', personId: 'user-1', runId, principal: { kind: 'person', id: 'user-1', claims: [] }, scope: { conversationId: id }, startedBy: 'person', state: 'live', issuedAt: 'x', ...(heard ? { aboutBuilds: true } : {}) });
      await nodes(kept).save.run(request('save-conversation', { values: { conversationId: id }, reply: reply({ content: 'done' }), compaction: { summary: 's', through: 1 }, history: { base: 0, ends: [1, 1] } }, { id: '{{values.conversationId}}' }, { identity: { ...run().identity, runId }, launch: { ownerId: 'user-1' } }));
      return (await db.engine.getConversation('user-1', id))!;
    };
    const without = await savedAs('unheard', false);
    expect(without.compaction).toEqual({ summary: 's', through: 2, withoutBuilds: true });
    expect(without.messages.at(-1)).not.toHaveProperty('aboutBuilds');
    const withThem = await savedAs('heard', true);
    expect(withThem.compaction).toEqual({ summary: 's', through: 2 });
    expect(withThem.messages.at(-1)).toMatchObject({ content: 'done', aboutBuilds: true });
  });
});

describe('a room that people change while Koala\'s answer is being saved', () => {
  const person = (id: string, by: string, content: string, over: Partial<ConversationMessage> = {}) => said({ id, role: 'user', author: { kind: 'person', id: by }, content, ...over });

  const savingWhile = async (room: Partial<Conversation>, meanwhile: (db: Awaited<ReturnType<typeof testDatabase>>) => Promise<unknown>, inputs: Record<string, unknown> = {}) => {
    const db = await testDatabase();
    await db.engine.saveConversation({ id: 'channel-p1', ownerId: 'user-1', kind: 'channel', projectId: 'p1', title: 'Shop', createdAt: 'x', updatedAt: 'x', messages: [], ...room });
    const kept = storesFromDatabase(db, noMemoryIndex).conversations;
    const read: ConversationStore['get'] = async (ownerId, id) => {
      const found = await kept.get(ownerId, id);
      await meanwhile(db);
      return found;
    };
    const outcome = await nodes({ ...kept, get: read }).save.run(request('save-conversation', { values: { conversationId: 'channel-p1' }, asked: 'and now?', reply: reply(), ...inputs }, { id: '{{values.conversationId}}' }));
    expect(outcome).toMatchObject({ exit: 'saved' });
    return (await db.engine.getConversation('user-1', 'channel-p1'))!;
  };

  const underWay: Partial<Conversation> = {
    messages: [person('m1', 'ann', 'first'), person('m2', 'bo', 'typo hree'), person('m3', 'bo', 'said too much'), person('m4', 'user-1', 'and now?', { runId: 'r' })],
    liveTurn: { runId: 'r', startedAt: 'x' },
  };

  it('keeps a reaction, a post, an edit and a deletion that landed between the save\'s read and its write', async () => {
    const after = await savingWhile(underWay, async (db) => {
      expect(await db.engine.changeMessage('user-1', 'channel-p1', 'm1', { kind: 'react', emoji: '👍', by: 'bo' })).toBe(true);
      expect(await db.engine.appendMessage('user-1', 'channel-p1', person('m5', 'ann', 'one more thing'))).toBe(true);
      expect(await db.engine.changeMessage('user-1', 'channel-p1', 'm2', { kind: 'edit', by: 'bo', content: 'typo three', at: 'later' })).toBe(true);
      expect(await db.engine.changeMessage('user-1', 'channel-p1', 'm3', { kind: 'delete', by: 'bo', at: 'later' })).toBe(true);
    });

    expect(after.messages.map((one) => [one.role, one.content])).toEqual([
      ['user', 'first'], ['user', 'typo three'], ['user', ''], ['user', 'and now?'], ['user', 'one more thing'], ['assistant', 'three of them'],
    ]);
    expect(after.messages[0]!.reactions).toEqual([{ emoji: '👍', by: 'bo' }]);
    expect(after.messages[1]!.editedAt).toBe('later');
    expect(after.messages[2]!.deletedAt).toBe('later');
    expect(after.liveTurn).toBeUndefined();
  });

  it('keeps a tool allowed, auto mode turned on, a server switched on and another turn begun in that moment, and its own summary and session', async () => {
    const later = { runId: 'r-later', startedAt: 'later' };
    const after = await savingWhile({ ...underWay, liveTurn: later, machineSessions: { 'd1.local:gemini': 'old' } }, async (db) => {
      await db.engine.allowToolInConversation('user-1', 'channel-p1', 'run_command');
      await db.engine.setConversationAutoMode('user-1', 'channel-p1', true);
    }, { session: { key: 'd1.local:codex', id: 's-7' }, compaction: { summary: 'the first two', through: 2 }, history: { base: 0, ends: [1, 2, 3, 4] } });

    expect(after).toMatchObject({ allowedTools: ['run_command'], autoMode: true, liveTurn: later, compaction: { summary: 'the first two', through: 2 } });
    expect(after.machineSessions).toEqual({ 'd1.local:gemini': 'old', 'd1.local:codex': 's-7' });
  });

  it('writes what was asked and answered word for word, whatever signs they hold', async () => {
    const after = await savingWhile({ messages: [] }, async () => undefined, { asked: '$messages costs $5', reply: reply({ content: '$title', thinking: '$$ROOT' }) });

    expect(after.messages.map((one) => [one.content, one.reasoning])).toEqual([['$messages costs $5', undefined], ['$title', '$$ROOT']]);
  });
});

describe('a conversation that outgrew its window, across turns', () => {
  const stored = [
    said({ role: 'user', content: 'one' }),
    said({ role: 'assistant', content: '' }),
    said({ role: 'assistant', content: 'two' }),
    said({ role: 'user', content: 'three' }),
    said({ role: 'assistant', content: 'four' }),
  ];

  it('is loaded with its summary in place of the messages it covers, saying where each stored message ends', () => {
    const plain = loadedMessages({ messages: stored });
    expect(plain.messages.map((message) => message.content)).toEqual(['one', 'two', 'three', 'four']);
    expect(plain.history).toEqual({ base: 0, ends: [1, 1, 2, 3, 4] });

    const summarised = loadedMessages({ messages: stored, compaction: { summary: 'one and two', through: 3 } });
    expect(summarised.messages.map((message) => message.content)).toEqual([`${COMPACTION_PREFIX}\n\none and two`, 'three', 'four']);
    expect(summarised.history).toEqual({ base: 3, ends: [2, 3] });
  });

  it('keeps a turn\'s compaction against the stored messages it covers whole, and nothing when it covers none', () => {
    const { history } = loadedMessages({ messages: stored });
    expect(storedCompaction({ summary: 's', through: 2 }, history)).toEqual({ summary: 's', through: 3 });
    expect(storedCompaction({ summary: 's', through: 0 }, history)).toBeUndefined();

    const later = loadedMessages({ messages: stored, compaction: { summary: 'one and two', through: 3 } }).history;
    expect(storedCompaction({ summary: 's2', through: 2 }, later)).toEqual({ summary: 's2', through: 4 });
    expect(storedCompaction({ summary: 's2', through: 1 }, later)).toBeUndefined();
    expect(storedCompaction(undefined, later)).toBeUndefined();
  });

  it('is saved with the summary the turn ended up sending, so the next turn starts from it', async () => {
    const { rows, kept } = store([{ id: 'c-1', ownerId: 'user-1', title: 'Long', createdAt: 'x', updatedAt: 'x', messages: stored } as Conversation]);
    const history = loadedMessages({ messages: stored }).history;

    await nodes(kept).save.run(request('save-conversation', {
      values: { conversationId: 'c-1' }, asked: 'five?', reply: reply(), compaction: { summary: 'the first four', through: 3 }, history,
    }, { id: '{{values.conversationId}}' }));

    expect(rows[0]!.compaction).toEqual({ summary: 'the first four', through: 4 });
    expect(rows[0]!.messages).toHaveLength(7);
    const next = await nodes(kept).load.run(request('load-conversation', { values: { conversationId: 'c-1' } }, { id: '{{values.conversationId}}' })) as { outputs: { messages: { content: string }[] } };
    expect(next.outputs.messages.map((message) => message.content)).toEqual([`${COMPACTION_PREFIX}\n\nthe first four`, 'four', 'five?', 'three of them']);
  });
});
