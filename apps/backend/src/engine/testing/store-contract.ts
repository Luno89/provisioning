import { describe, expect, it } from 'vitest';
import type { ActionProposal, McpRequest } from '@koala/harness-types';
import type { PersonaRecord, ToolDefinition, ToolGrant, WorkspaceDependency } from '@koala/agent-engine';
import type { EngineEvent } from '@koala/agent-engine';
import type { RunEffort } from '@koala/agent-engine/procedure';
import type { AuthoredExtension } from '../lib/authored-extensions.js';
import { type Conversation, type ConversationMessage, NoNoteToAskError } from '../lib/conversations.js';
import type { DefinitionVersion, NewDefinitionVersion } from '../lib/definition-versions.js';
import type { McpServerRecord } from '../lib/mcp-servers.js';
import { MARK_MESSAGE_CHARS, type TurnLogEntry } from '../lib/turn-log.js';
import type { PoisoningSignal } from '../lib/poisoning.js';
import type { ProcedureSource } from '../lib/procedure-source.js';
import type { PublishedWorkspace } from '../lib/published-workspace.js';
import type { RunGrant } from '../lib/run-grants.js';
import type { StoredNodeTrace } from '../lib/run-traces.js';
import type { WorkspaceImageSpec } from '../lib/workspace-image-seeds.js';
import type { EngineStore } from '../store.js';

const start = Math.floor(Date.now() / 3_600_000) * 3_600_000 - 3_600_000;
const at = (minute: number): string => new Date(start + minute * 60_000).toISOString();

const conversation = (over: Partial<Conversation> = {}): Conversation => ({ id: 'chat-1', ownerId: 'owner-1', title: 'A chat', messages: [], createdAt: at(0), updatedAt: at(0), ...over });
const said = (content: string, minute: number): ConversationMessage => ({ role: 'user', content, at: at(minute) });
const notice = (key: string, minute: number): ConversationMessage => ({ role: 'notice', author: { kind: 'platform' }, content: `notice ${key}`, at: at(minute), notice: { key, kind: 'tree-quiet', text: `notice ${key}`, refs: {}, actions: [] } });

const started = (runId: string, agentId: string, parentRunId?: string): EngineEvent => ({ type: 'run.started', runId, at: at(0), agentId, loopId: 'loop', ...(parentRunId ? { parentRunId } : {}) });
const noticed = (runId: string, message: string): EngineEvent => ({ type: 'notice', runId, at: at(0), level: 'warn', message });
const turn = (turnId: string, seq: number, events: EngineEvent[], over: Partial<TurnLogEntry> = {}): TurnLogEntry => ({ turnId, ownerId: 'owner-1', seq, events, at: at(seq), ...over });

const effort = (runId: string, over: Partial<RunEffort> = {}): RunEffort => ({
  runId, ownerId: 'owner-1', agentSlug: 'koala', procedureId: 'chat', procedureVersion: '1', modelKey: 'model-a', modelLabel: 'Model A', outcome: 'ok',
  rounds: 1, toolCalls: 0, totalTokens: 10, childRuns: 0, longestReply: 5, cappedAt: 0, steps: 3, wallClockMs: 100, ask: 'hello', limits: {}, finishedAt: at(1), ...over,
});

const trace = (runId: string, sequence: number, over: Partial<StoredNodeTrace> = {}): StoredNodeTrace => ({
  sequence, step: sequence, node: `node-${sequence}`, origin: `node-${sequence}`, kind: 'model-turn', role: 'step', cleanup: false, startedAt: sequence, durationMs: 1, inputs: { n: sequence },
  runId, ownerId: 'owner-1', agentSlug: 'koala', procedureId: 'chat', procedureVersion: '1', ...over,
});

const grant = (id: string, over: Partial<RunGrant> = {}): RunGrant => ({
  id, ownerId: 'owner-1', personId: 'owner-1', runId: `run-${id}`, principal: { kind: 'person', id: 'owner-1', claims: [] }, scope: {}, startedBy: 'person', state: 'live', issuedAt: at(0), ...over,
});

const signal = (id: string, over: Partial<PoisoningSignal> = {}): PoisoningSignal => ({
  id, ownerId: 'owner-1', kind: 'canary', severity: 'certain', state: 'open', at: at(1), readsKey: 'reads-1', runId: 'run-1', tool: 'fetch_web_page', said: 'the canary left', ...over,
});

const persona = (slug: string, ownerId?: string): PersonaRecord => ({
  slug, ...(ownerId ? { ownerId } : {}), name: slug, description: `${slug} does things`, version: '1', prompt: 'Be helpful.', guidance: '', returns: 'an answer', failures: [], procedure: 'chat', environment: {},
});

const tool = (name: string, ownerId?: string): ToolDefinition => ({
  name, ...(ownerId ? { ownerId } : {}), summary: `${name} tool`, binding: 'platform', effect: 'read', idempotent: true, openWorld: false, parameters: { type: 'object', properties: {} }, returns: 'text', failures: [],
});

const procedure = (id: string, ownerId?: string): ProcedureSource => ({ id, ...(ownerId ? { ownerId } : {}), version: '1', source: `{"id":"${id}"}`, updatedAt: at(0) });

const kept = (id: string, over: Partial<NewDefinitionVersion> = {}): NewDefinitionVersion => ({ ownerId: 'owner-1', kind: 'procedure', id, name: 'contents-1', at: at(1), by: { kind: 'person', id: 'owner-1' }, changed: [], ...over });

const image = (id: WorkspaceImageSpec['id'], ownerId?: string): WorkspaceImageSpec => ({
  id, ...(ownerId ? { ownerId } : {}), image: `koala/${id}:1`, summary: `${id} image`, available: ['git'], absent: [], packageAccess: { env: [], egress: [] },
});

const mcpRequest = (id: string, over: Partial<McpRequest> = {}): McpRequest => ({ id, ownerId: 'owner-1', conversationId: 'chat-1', server: 'github', why: 'to read issues', status: 'requested', createdAt: at(1), updatedAt: at(1), ...over });

const proposal = (id: string, over: Partial<ActionProposal> = {}): ActionProposal => ({ id, ownerId: 'owner-1', kind: 'deploy_app', summary: 'Deploy it', detail: [], params: {}, status: 'proposed', createdAt: at(1), updatedAt: at(1), ...over });

const published = (treeId: string, ownerId = 'owner-1'): PublishedWorkspace => ({
  ownerId, treeId, file: { needs: ['node'] }, fingerprint: `fp-${treeId}`, image: `registry/${treeId}:1`, provides: ['node'], lines: [], env: [], baseEnv: [], publishedAt: at(0),
});

const server = (id: string, name: string, ownerId = 'owner-1'): McpServerRecord => ({ id, ownerId, name, runs: { where: 'hosted', url: `https://${name}.example.com/mcp` }, createdAt: at(0), updatedAt: at(0) });

const dependency = (name: string, ownerId = 'owner-1'): WorkspaceDependency & { ownerId: string } => ({ name, ownerId, summary: `${name} dependency`, provides: [name], install: [{ via: 'npm', packages: [name] }] });

const toolGrant = (agent: string, granted: string, over: Partial<ToolGrant & { ownerId: string }> = {}): ToolGrant & { ownerId: string } => ({ ownerId: 'owner-1', agent, tool: granted, ...over });

const extension = (id: string, ownerId = 'owner-1'): AuthoredExtension => ({ ownerId, id, title: id, describe: `${id} extension`, operations: [], tools: [], personas: [], procedures: [], createdAt: at(0), updatedAt: at(0) });

export function engineStoreContract(make: () => Promise<EngineStore>): void {
  describe('conversations', () => {
    it('keeps a new conversation for its owner only, and says when one is already there and leaves that one as it is', async () => {
      const store = await make();
      expect(await store.saveConversation(conversation({ modelId: 'model-a', messages: [said('hello', 1)] }))).toBe(true);
      expect(await store.getConversation('owner-1', 'chat-1')).toEqual(conversation({ modelId: 'model-a', messages: [said('hello', 1)] }));
      expect(await store.getConversation('owner-2', 'chat-1')).toBeUndefined();
      expect(await store.getConversation('owner-1', 'never')).toBeUndefined();
      expect(await store.saveConversation(conversation({ title: 'Renamed' }))).toBe(false);
      expect(await store.getConversation('owner-1', 'chat-1')).toEqual(conversation({ modelId: 'model-a', messages: [said('hello', 1)] }));
    });

    it('keeps how far each person has read in each room, never moving back, answers what it was before, and forgets it with the room', async () => {
      const store = await make();
      await store.saveConversation(conversation());
      const room = { personId: 'bo', conversationId: 'chat-1' };
      expect(await store.markRoomRead({ ...room, through: 2, at: at(1) })).toBeUndefined();
      const first = { id: 'bo:chat-1', ownerId: 'bo', conversationId: 'chat-1', through: 2, firstAt: at(1), seenAt: at(1) };
      expect(await store.getRoomReads('bo')).toEqual([first]);
      expect(await store.markRoomRead({ ...room, through: 5, at: at(2) })).toEqual(first);
      expect(await store.markRoomRead({ ...room, through: 3, at: at(3) })).toEqual({ ...first, through: 5, seenAt: at(2) });
      await store.markRoomRead({ personId: 'bo', conversationId: 'chat-2', through: 1, at: at(4) });
      await store.markRoomRead({ personId: 'ann', conversationId: 'chat-1', through: 9, at: at(5) });
      expect((await store.getRoomReads('bo')).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
        { ...first, through: 5, seenAt: at(3) },
        { id: 'bo:chat-2', ownerId: 'bo', conversationId: 'chat-2', through: 1, firstAt: at(4), seenAt: at(4) },
      ]);
      await store.deleteConversation('chat-1');
      expect((await store.getRoomReads('bo')).map((read) => read.conversationId)).toEqual(['chat-2']);
      expect(await store.getRoomReads('ann')).toEqual([]);
    });

    it('opens a turn with what was asked, once, in a new conversation or one already there, and never in another person\'s', async () => {
      const store = await make();
      const asked = { ownerId: 'owner-1', conversationId: 'chat-1', runId: 'r1', message: '$title costs $5', now: at(1), messageId: 'm1' };
      const opened = await store.openTurn({ ...asked, title: '$name' });
      expect(opened).toEqual(conversation({ title: '$name', createdAt: at(1), updatedAt: at(1), liveTurn: { runId: 'r1', startedAt: at(1) }, messages: [{ id: 'm1', role: 'user', author: { kind: 'person', id: 'owner-1' }, content: '$title costs $5', at: at(1), runId: 'r1' }] }));
      expect(await store.getConversation('owner-1', 'chat-1')).toEqual(opened);
      expect(await store.openTurn({ ...asked, now: at(2) })).toEqual(opened);

      const attachments = [{ fileId: 'f1', name: 'x.png' }];
      const second = await store.openTurn({ ...asked, runId: 'r2', message: 'second', messageId: 'm2', askedBy: 'bo', attachments, now: at(3), title: 'Other' });
      expect(second).toEqual({ ...opened, updatedAt: at(3), liveTurn: { runId: 'r2', startedAt: at(3) }, messages: [...opened.messages, { id: 'm2', role: 'user', author: { kind: 'person', id: 'bo' }, content: 'second', at: at(3), runId: 'r2', attachments }] });
      expect(await store.getConversation('owner-1', 'chat-1')).toEqual(second);

      await expect(store.openTurn({ ...asked, ownerId: 'owner-2', runId: 'r3' })).rejects.toThrow('You have no conversation with that id.');
      expect(await store.getConversation('owner-1', 'chat-1')).toEqual(second);
    });

    it('opens a turn on a message its author posted earlier, once, and refuses one that is not there or was asked already', async () => {
      const store = await make();
      const posted = (id: string, by: string, content: string): ConversationMessage => ({ id, role: 'user', author: { kind: 'person', id: by }, content, at: at(1) });
      await store.saveConversation(conversation({ messages: [posted('m1', 'ann', 'does it match?'), posted('m2', 'bo', 'does it match?')] }));
      const asked = { ownerId: 'owner-1', conversationId: 'chat-1', runId: 'r1', message: 'does it match?', asks: at(1), askedBy: 'bo', now: at(2) };
      const opened = await store.openTurn(asked);
      expect(opened).toEqual(conversation({ messages: [posted('m1', 'ann', 'does it match?'), { ...posted('m2', 'bo', 'does it match?'), runId: 'r1' }], liveTurn: { runId: 'r1', startedAt: at(2) }, updatedAt: at(2) }));
      expect(await store.openTurn({ ...asked, now: at(3) })).toEqual(opened);
      await expect(store.openTurn({ ...asked, runId: 'r2' })).rejects.toThrow(NoNoteToAskError);
      await expect(store.openTurn({ ...asked, runId: 'r2', asks: at(9), askedBy: 'ann' })).rejects.toThrow(NoNoteToAskError);
      await expect(store.openTurn({ ...asked, runId: 'r2', conversationId: 'never' })).rejects.toThrow(NoNoteToAskError);
      expect(await store.getConversation('owner-1', 'chat-1')).toEqual(opened);
      expect(await store.getConversation('owner-1', 'never')).toBeUndefined();
    });

    it('closes a turn with its reply, once, leaving another run\'s turn under way', async () => {
      const store = await make();
      await store.saveConversation(conversation({ messages: [said('hello', 1)], liveTurn: { runId: 'r1', startedAt: at(1) } }));
      const closing = { ownerId: 'owner-1', conversationId: 'chat-1', runId: 'r1', now: at(2), reply: { id: 'a1', content: '$messages', at: at(2), reasoning: '$$ROOT', toolCalls: [{ id: 'c1', name: 'get_logs', args: '{"$x.y":1}', ok: true, digest: '$d' }] } };
      const closed = await store.closeTurn(closing);
      expect(closed).toEqual(conversation({ updatedAt: at(2), messages: [said('hello', 1), { ...closing.reply, role: 'assistant', runId: 'r1' }] }));
      expect(await store.getConversation('owner-1', 'chat-1')).toEqual(closed);
      expect(closed).not.toHaveProperty('liveTurn');
      expect(await store.closeTurn({ ...closing, now: at(3) })).toEqual(closed);

      await store.openTurn({ ownerId: 'owner-1', conversationId: 'chat-1', runId: 'r2', message: 'again', now: at(4) });
      expect((await store.closeTurn({ ...closing, runId: 'r0', reply: { content: '', at: at(5) }, now: at(5) }))?.liveTurn).toEqual({ runId: 'r2', startedAt: at(4) });
      expect(await store.closeTurn({ ...closing, conversationId: 'never' })).toBeUndefined();
      expect(await store.closeTurn({ ...closing, ownerId: 'owner-2', runId: 'r2' })).toBeUndefined();
      expect((await store.getConversation('owner-1', 'chat-1'))?.liveTurn?.runId).toBe('r2');
    });

    it('keeps with a closed turn a summary that covers more than the last, and each machine\'s session beside the others', async () => {
      const store = await make();
      await store.saveConversation(conversation({ messages: [said('hello', 1)] }));
      const closing = (runId: string) => ({ ownerId: 'owner-1', conversationId: 'chat-1', runId, now: at(2), reply: { content: 'ok', at: at(2) } });
      const first = await store.closeTurn({ ...closing('r1'), compaction: { summary: '$one', through: 2 }, session: { key: 'd1.local:gemini', id: '$s1' } });
      expect(first).toMatchObject({ compaction: { summary: '$one', through: 2 }, machineSessions: { 'd1.local:gemini': '$s1' } });
      const second = await store.closeTurn({ ...closing('r2'), compaction: { summary: 'less', through: 2 }, session: { key: 'd2', id: 's2' } });
      expect(second).toMatchObject({ compaction: { summary: '$one', through: 2 }, machineSessions: { 'd1.local:gemini': '$s1', d2: 's2' } });
      expect(await store.closeTurn({ ...closing('r3'), compaction: { summary: 'more', through: 3 } })).toMatchObject({ compaction: { summary: 'more', through: 3 }, machineSessions: { 'd1.local:gemini': '$s1', d2: 's2' } });
    });

    it('changes only the picks it is given, taking away one given as undefined', async () => {
      const store = await make();
      await store.saveConversation(conversation({ modelId: 'model-a', agentSlug: 'heron', messages: [said('hello', 1)] }));
      expect(await store.changeConversation('owner-1', 'chat-1', { modelId: undefined, mcpServers: ['docs'], updatedAt: at(2) })).toEqual(conversation({ agentSlug: 'heron', mcpServers: ['docs'], messages: [said('hello', 1)], updatedAt: at(2) }));
      expect(await store.getConversation('owner-1', 'chat-1')).not.toHaveProperty('modelId');
      expect(await store.changeConversation('owner-2', 'chat-1', { modelId: 'x', updatedAt: at(3) })).toBeUndefined();
      expect(await store.changeConversation('owner-1', 'never', { modelId: 'x', updatedAt: at(3) })).toBeUndefined();
      expect((await store.getConversation('owner-1', 'chat-1'))?.updatedAt).toBe(at(2));
    });

    it('adds servers and namespaces to those a conversation has, each once', async () => {
      const store = await make();
      await store.saveConversation(conversation({ mcpServers: ['docs'] }));
      expect(await store.addToConversation('owner-1', 'chat-1', { mcpServers: ['docs', 'gitea'] }, at(2))).toEqual(conversation({ mcpServers: ['docs', 'gitea'], updatedAt: at(2) }));
      expect(await store.addToConversation('owner-1', 'chat-1', { platformNamespaces: ['traefik'] }, at(3))).toEqual(conversation({ mcpServers: ['docs', 'gitea'], platformNamespaces: ['traefik'], updatedAt: at(3) }));
      expect(await store.addToConversation('owner-2', 'chat-1', { mcpServers: ['x'] }, at(4))).toBeUndefined();
      expect(await store.addToConversation('owner-1', 'never', { mcpServers: ['x'] }, at(4))).toBeUndefined();
    });

    it('refuses to save over another person\'s conversation and leaves theirs as it was', async () => {
      const store = await make();
      await store.saveConversation(conversation());
      await expect(store.saveConversation(conversation({ ownerId: 'owner-2', title: 'Taken' }))).rejects.toThrow('You have no conversation with that id.');
      expect(await store.getConversation('owner-1', 'chat-1')).toEqual(conversation());
    });

    it('lists every person\'s conversations and forgets one when deleted', async () => {
      const store = await make();
      await store.saveConversation(conversation());
      await store.saveConversation(conversation({ id: 'chat-2', ownerId: 'owner-2' }));
      expect((await store.getConversations()).map((found) => found.id).sort()).toEqual(['chat-1', 'chat-2']);
      await store.deleteConversation('chat-1');
      expect((await store.getConversations()).map((found) => found.id)).toEqual(['chat-2']);
    });

    it('leaves out a field saved as undefined', async () => {
      const store = await make();
      await store.saveConversation(conversation({ modelId: undefined }));
      expect(await store.getConversation('owner-1', 'chat-1')).not.toHaveProperty('modelId');
    });

    it('hands back a copy, so changing what it read changes nothing stored', async () => {
      const store = await make();
      await store.saveConversation(conversation({ messages: [said('hello', 1)] }));
      const read = await store.getConversation('owner-1', 'chat-1');
      read!.title = 'changed';
      read!.messages.push(said('more', 2));
      expect(await store.getConversation('owner-1', 'chat-1')).toEqual(conversation({ messages: [said('hello', 1)] }));
    });

    it('appends a message for the owner and moves the conversation\'s updatedAt to it', async () => {
      const store = await make();
      await store.saveConversation(conversation({ messages: [said('first', 1)] }));
      expect(await store.appendMessage('owner-1', 'chat-1', said('second', 5))).toBe(true);
      expect(await store.appendMessage('owner-2', 'chat-1', said('intruder', 6))).toBe(false);
      expect(await store.appendMessage('owner-1', 'never', said('lost', 6))).toBe(false);
      expect(await store.getConversation('owner-1', 'chat-1')).toMatchObject({ messages: [said('first', 1), said('second', 5)], updatedAt: at(5) });
    });

    it('posts a notice once per key and refuses a message that is not a notice', async () => {
      const store = await make();
      await store.saveConversation(conversation());
      expect(await store.appendNotice('owner-1', 'chat-1', notice('tree-quiet:1', 2))).toBe(true);
      expect(await store.appendNotice('owner-1', 'chat-1', notice('tree-quiet:1', 3))).toBe(false);
      expect(await store.appendNotice('owner-1', 'chat-1', said('not a notice', 3))).toBe(false);
      expect(await store.appendNotice('owner-2', 'chat-1', notice('tree-quiet:2', 3))).toBe(false);
      expect(await store.appendNotice('owner-1', 'chat-1', notice('tree-quiet:2', 4))).toBe(true);
      const stored = await store.getConversation('owner-1', 'chat-1');
      expect(stored?.messages.map((message) => message.notice?.key)).toEqual(['tree-quiet:1', 'tree-quiet:2']);
      expect(stored?.updatedAt).toBe(at(4));
    });

    it('changes one message in place by its id: a reaction added once and taken away, the author\'s new words, and a deletion that leaves a line', async () => {
      const store = await make();
      const mine: ConversationMessage = { id: 'm1', role: 'user', author: { kind: 'person', id: 'bo' }, content: 'first', at: at(1), attachments: [{ fileId: 'f1', name: 'x.png' }] };
      const koalas: ConversationMessage = { id: 'm2', role: 'assistant', author: { kind: 'agent', slug: 'koala' }, content: 'second', at: at(2) };
      await store.saveConversation(conversation({ messages: [mine, koalas, { ...notice('tree-quiet:1', 3), id: 'm3' }], updatedAt: at(3) }));
      const kept = async (id: string) => (await store.getConversation('owner-1', 'chat-1'))?.messages.find((message) => message.id === id);

      expect(await store.changeMessage('owner-1', 'chat-1', 'm1', { kind: 'react', emoji: '👍', by: 'ann' })).toBe(true);
      expect(await store.changeMessage('owner-1', 'chat-1', 'm1', { kind: 'react', emoji: '👍', by: 'ann' })).toBe(false);
      expect(await store.changeMessage('owner-1', 'chat-1', 'm1', { kind: 'react', emoji: '👍', by: 'cy' })).toBe(true);
      expect(await store.changeMessage('owner-1', 'chat-1', 'm2', { kind: 'react', emoji: '🎉', by: 'ann' })).toBe(true);
      expect((await kept('m1'))?.reactions).toEqual([{ emoji: '👍', by: 'ann' }, { emoji: '👍', by: 'cy' }]);
      expect(await store.changeMessage('owner-1', 'chat-1', 'm1', { kind: 'unreact', emoji: '👍', by: 'ann' })).toBe(true);
      expect(await store.changeMessage('owner-1', 'chat-1', 'm1', { kind: 'unreact', emoji: '👍', by: 'ann' })).toBe(false);
      expect((await kept('m1'))?.reactions).toEqual([{ emoji: '👍', by: 'cy' }]);
      expect((await kept('m2'))?.reactions).toEqual([{ emoji: '🎉', by: 'ann' }]);

      expect(await store.changeMessage('owner-1', 'chat-1', 'm1', { kind: 'edit', by: 'bo', content: 'first, again', at: at(7) })).toBe(true);
      expect(await kept('m1')).toMatchObject({ ...mine, content: 'first, again', editedAt: at(7), reactions: [{ emoji: '👍', by: 'cy' }] });

      expect(await store.changeMessage('owner-1', 'chat-1', 'm1', { kind: 'delete', by: 'bo', at: at(8) })).toBe(true);
      const gone = await kept('m1');
      expect(gone).toMatchObject({ id: 'm1', role: 'user', author: { kind: 'person', id: 'bo' }, content: '', at: at(1), deletedAt: at(8) });
      expect(gone).not.toHaveProperty('attachments');
      expect(gone).not.toHaveProperty('editedAt');
      expect(gone?.reactions ?? []).toEqual([]);
      const whole = await store.getConversation('owner-1', 'chat-1');
      expect(whole?.messages.map((message) => message.id)).toEqual(['m1', 'm2', 'm3']);
      expect(whole?.messages[1]).toMatchObject({ content: 'second' });
      expect(whole?.updatedAt).toBe(at(3));
    });

    it('changes no message that is not the asker\'s to change, is deleted, is a notice, or is in another owner\'s conversation', async () => {
      const store = await make();
      const mine: ConversationMessage = { id: 'm1', role: 'user', author: { kind: 'person', id: 'bo' }, content: 'first', at: at(1) };
      const koalas: ConversationMessage = { id: 'm2', role: 'assistant', author: { kind: 'agent', slug: 'koala' }, content: 'second', at: at(2) };
      const deleted: ConversationMessage = { id: 'm4', role: 'user', author: { kind: 'person', id: 'bo' }, content: '', at: at(1), deletedAt: at(2) };
      const before = [mine, koalas, { ...notice('tree-quiet:1', 3), id: 'm3' }, deleted, said('written with no id', 4)];
      await store.saveConversation(conversation({ messages: before }));

      expect(await store.changeMessage('owner-1', 'chat-1', 'm1', { kind: 'edit', by: 'ann', content: 'not mine', at: at(7) })).toBe(false);
      expect(await store.changeMessage('owner-1', 'chat-1', 'm1', { kind: 'delete', by: 'ann', at: at(7) })).toBe(false);
      expect(await store.changeMessage('owner-1', 'chat-1', 'm2', { kind: 'edit', by: 'bo', content: 'not mine', at: at(7) })).toBe(false);
      expect(await store.changeMessage('owner-1', 'chat-1', 'm2', { kind: 'delete', by: 'koala', at: at(7) })).toBe(false);
      expect(await store.changeMessage('owner-1', 'chat-1', 'm3', { kind: 'react', emoji: '👍', by: 'ann' })).toBe(false);
      expect(await store.changeMessage('owner-1', 'chat-1', 'm3', { kind: 'delete', by: 'bo', at: at(7) })).toBe(false);
      expect(await store.changeMessage('owner-1', 'chat-1', 'm4', { kind: 'react', emoji: '👍', by: 'ann' })).toBe(false);
      expect(await store.changeMessage('owner-1', 'chat-1', 'm4', { kind: 'edit', by: 'bo', content: 'back', at: at(7) })).toBe(false);
      expect(await store.changeMessage('owner-1', 'chat-1', 'm4', { kind: 'delete', by: 'bo', at: at(7) })).toBe(false);
      expect(await store.changeMessage('owner-1', 'chat-1', 'never', { kind: 'react', emoji: '👍', by: 'ann' })).toBe(false);
      expect(await store.changeMessage('owner-2', 'chat-1', 'm1', { kind: 'react', emoji: '👍', by: 'ann' })).toBe(false);
      expect(await store.changeMessage('owner-1', 'never', 'm1', { kind: 'react', emoji: '👍', by: 'ann' })).toBe(false);
      expect((await store.getConversation('owner-1', 'chat-1'))?.messages).toEqual(before);
    });

    it('allows a tool in a conversation once, saying whether the conversation was the owner\'s', async () => {
      const store = await make();
      await store.saveConversation(conversation());
      expect(await store.allowToolInConversation('owner-1', 'chat-1', 'run_command')).toBe(true);
      expect(await store.allowToolInConversation('owner-1', 'chat-1', 'run_command')).toBe(true);
      expect(await store.allowToolInConversation('owner-1', 'chat-1', 'store_file')).toBe(true);
      expect(await store.allowToolInConversation('owner-2', 'chat-1', 'deploy')).toBe(false);
      expect((await store.getConversation('owner-1', 'chat-1'))?.allowedTools).toEqual(['run_command', 'store_file']);
    });

    it('switches auto mode on and off, removing the field when off', async () => {
      const store = await make();
      await store.saveConversation(conversation());
      expect(await store.setConversationAutoMode('owner-1', 'chat-1', true)).toBe(true);
      expect((await store.getConversation('owner-1', 'chat-1'))?.autoMode).toBe(true);
      expect(await store.setConversationAutoMode('owner-1', 'chat-1', false)).toBe(true);
      expect(await store.getConversation('owner-1', 'chat-1')).not.toHaveProperty('autoMode');
      expect(await store.setConversationAutoMode('owner-1', 'chat-1', false)).toBe(true);
      expect(await store.setConversationAutoMode('owner-2', 'chat-1', true)).toBe(false);
      expect(await store.setConversationAutoMode('owner-1', 'never', true)).toBe(false);
    });

    it('binds a conversation to a tree only once, and only for its owner', async () => {
      const store = await make();
      await store.saveConversation(conversation());
      await store.saveConversation(conversation({ id: 'chat-2' }));
      const before = Date.now();
      expect(await store.bindConversation('owner-2', 'chat-1', { treeId: 'tree-x' })).toBe(false);
      expect(await store.bindConversation('owner-1', 'chat-1', { treeId: 'tree-1', projectId: 'project-1' })).toBe(true);
      expect(await store.bindConversation('owner-1', 'chat-1', { treeId: 'tree-2' })).toBe(false);
      expect(await store.bindConversation('owner-1', 'chat-2', { treeId: 'tree-3' })).toBe(true);
      expect(await store.bindConversation('owner-1', 'never', { treeId: 'tree-4' })).toBe(false);
      const bound = await store.getConversation('owner-1', 'chat-1');
      expect(bound).toMatchObject({ treeId: 'tree-1', projectId: 'project-1' });
      expect(Date.parse(bound!.updatedAt)).toBeGreaterThanOrEqual(before - 1000);
      expect(await store.getConversation('owner-1', 'chat-2')).not.toHaveProperty('projectId');
    });
    it('drops attachments that name no kept file from every message, keeping the messages and anything else, once', async () => {
      const store = await make();
      const kept = { fileId: 'f1', name: 'brief.pdf', size: 3 };
      const old = { name: 'old.pdf', path: 'attachments/old.pdf' } as unknown as typeof kept;
      const blank = { fileId: '', name: 'blank.txt' };
      const mixed: ConversationMessage = { ...said('both', 1), attachments: [kept, old] };
      const onlyOld: ConversationMessage = { ...said('only the old one', 2), attachments: [old, blank] };
      const untouched: ConversationMessage = { ...said('kept only', 3), attachments: [kept] };
      await store.saveConversation(conversation({ messages: [mixed, onlyOld, said('none', 4)] }));
      await store.saveConversation(conversation({ id: 'chat-2', messages: [untouched] }));
      await store.saveConversation(conversation({ id: 'chat-3', ownerId: 'owner-2', messages: [{ ...said('theirs', 1), attachments: [old] }] }));
      expect(await store.dropUnkeptAttachments()).toBe(2);
      expect((await store.getConversation('owner-1', 'chat-1'))?.messages).toEqual([{ ...said('both', 1), attachments: [kept] }, said('only the old one', 2), said('none', 4)]);
      expect((await store.getConversation('owner-1', 'chat-2'))?.messages).toEqual([untouched]);
      expect((await store.getConversation('owner-2', 'chat-3'))?.messages).toEqual([said('theirs', 1)]);
      expect(await store.dropUnkeptAttachments()).toBe(0);
      expect((await store.getConversation('owner-1', 'chat-1'))?.messages).toEqual([{ ...said('both', 1), attachments: [kept] }, said('only the old one', 2), said('none', 4)]);
    });
  });

  describe('the turn log', () => {
    it('reads a turn\'s entries after a sequence number, in order, for its owner only', async () => {
      const store = await make();
      await store.appendTurnLog(turn('turn-1', 2, [noticed('run-1', 'two')]));
      await store.appendTurnLog(turn('turn-1', 1, [started('run-1', 'koala')]));
      await store.appendTurnLog(turn('turn-1', 3, [noticed('run-1', 'three')]));
      await store.appendTurnLog(turn('turn-2', 1, [started('run-2', 'koala')]));
      expect((await store.getTurnLog('owner-1', 'turn-1', 0)).map((entry) => entry.seq)).toEqual([1, 2, 3]);
      expect(await store.getTurnLog('owner-1', 'turn-1', 2)).toEqual([turn('turn-1', 3, [noticed('run-1', 'three')])]);
      expect(await store.getTurnLog('owner-2', 'turn-1', 0)).toEqual([]);
    });

    it('hands back each entry\'s time as an ISO string, normalised to milliseconds', async () => {
      const store = await make();
      await store.appendTurnLog(turn('turn-1', 1, [], { at: at(0).replace('.000Z', 'Z') }));
      expect((await store.getTurnLog('owner-1', 'turn-1', 0))[0]?.at).toBe(at(0));
    });

    it('refuses a second entry with the same turn and sequence number', async () => {
      const store = await make();
      await store.appendTurnLog(turn('turn-1', 1, []));
      await expect(store.appendTurnLog(turn('turn-1', 1, [noticed('run-1', 'again')]))).rejects.toThrow();
      await store.appendTurnLog(turn('turn-2', 1, []));
      expect(await store.getTurnLog('owner-1', 'turn-1', 0)).toEqual([turn('turn-1', 1, [])]);
    });

    it('hands back copies of entries, so changing what it read changes nothing stored', async () => {
      const store = await make();
      await store.appendTurnLog(turn('turn-1', 1, [started('turn-1', 'koala')]));
      const [read] = await store.getTurnLog('owner-1', 'turn-1', 0);
      read!.events.length = 0;
      expect(await store.getTurnLog('owner-1', 'turn-1', 0)).toEqual([turn('turn-1', 1, [started('turn-1', 'koala')])]);
    });

    it('knows the last sequence number of a turn, whoever owns it, and zero for none', async () => {
      const store = await make();
      await store.appendTurnLog(turn('turn-1', 1, []));
      await store.appendTurnLog(turn('turn-1', 7, [], { ownerId: 'owner-2' }));
      await store.appendTurnLog(turn('turn-1', 4, []));
      expect(await store.lastTurnLogSeq('turn-1')).toBe(7);
      expect(await store.lastTurnLogSeq('never')).toBe(0);
    });

    it('lists the owner\'s turns that began since a time, newest first, up to the limit', async () => {
      const store = await make();
      await store.appendTurnLog(turn('turn-old', 1, [], { at: at(1) }));
      await store.appendTurnLog(turn('turn-a', 1, [], { at: at(10) }));
      await store.appendTurnLog(turn('turn-a', 2, [], { at: at(11) }));
      await store.appendTurnLog(turn('turn-b', 1, [], { at: at(20) }));
      await store.appendTurnLog(turn('turn-c', 1, [], { at: at(30) }));
      await store.appendTurnLog(turn('turn-other', 1, [], { at: at(40), ownerId: 'owner-2' }));
      expect((await store.recentTurns('owner-1', at(10), 10)).map((entry) => entry.turnId)).toEqual(['turn-c', 'turn-b', 'turn-a']);
      expect((await store.recentTurns('owner-1', at(10), 2)).map((entry) => entry.turnId)).toEqual(['turn-c', 'turn-b']);
      expect((await store.recentTurns('owner-1', at(10), 0)).map((entry) => entry.turnId)).toEqual(['turn-c', 'turn-b', 'turn-a']);
      expect((await store.recentTurns('owner-1', at(10), 10))[2]).toEqual(turn('turn-a', 1, [], { at: at(10) }));
    });

    it('knows whose a run is and who asked for it, for a turn or a run inside one', async () => {
      const store = await make();
      await store.appendTurnLog(turn('turn-1', 1, [started('turn-1', 'koala'), started('child-1', 'research', 'turn-1')]));
      await store.saveRunGrant(grant('g1', { runId: 'turn-1' }));
      await store.appendTurnLog(turn('turn-2', 1, [started('turn-2', 'koala')]));
      await store.saveRunGrant(grant('g2', { runId: 'turn-2', personId: 'cy', principal: { kind: 'person', id: 'cy', claims: [] } }));
      expect(await store.whoseRun('turn-1')).toEqual({ ownerId: 'owner-1', askerId: 'owner-1' });
      expect(await store.whoseRun('child-1')).toEqual({ ownerId: 'owner-1', askerId: 'owner-1' });
      expect(await store.whoseRun('turn-2')).toEqual({ ownerId: 'owner-1', askerId: 'cy' });
      expect(await store.whoseRun('never')).toBeUndefined();
    });

    it('knows whose a run is from its start, before anything it did is recorded, so an answer given at once is taken', async () => {
      const store = await make();
      await store.saveRunGrant(grant('g1', { runId: 'turn-1', personId: 'cy', principal: { kind: 'person', id: 'cy', claims: [] } }));
      expect(await store.whoseRun('turn-1')).toEqual({ ownerId: 'owner-1', askerId: 'cy' });
      expect(await store.whoseRun('turn-2')).toBeUndefined();
    });

    it('knows where a turn happens: whose it is, its conversation, and the project that conversation belongs to', async () => {
      const store = await make();
      await store.saveConversation({ id: 'channel-p1', ownerId: 'owner-1', projectId: 'p1', kind: 'channel', title: 'Shop', messages: [], createdAt: at(0), updatedAt: at(0) });
      await store.saveConversation({ id: 'own-chat', ownerId: 'owner-1', title: 'Mine', messages: [], createdAt: at(0), updatedAt: at(0) });
      await store.saveRunGrant(grant('g1', { runId: 'turn-1', scope: { conversationId: 'channel-p1' } }));
      await store.saveRunGrant(grant('g2', { runId: 'turn-2', scope: { conversationId: 'own-chat' } }));
      await store.saveRunGrant(grant('g3', { runId: 'turn-3' }));
      expect(await store.turnPlace('turn-1')).toEqual({ ownerId: 'owner-1', conversationId: 'channel-p1', projectId: 'p1' });
      expect(await store.turnPlace('turn-2')).toEqual({ ownerId: 'owner-1', conversationId: 'own-chat' });
      expect(await store.turnPlace('turn-3')).toEqual({ ownerId: 'owner-1' });
      expect(await store.turnPlace('never')).toBeUndefined();
    });

    it('knows a turn is about builds from when it started with them or was marked, through its grant\'s own saves, and marks its answer so', async () => {
      const store = await make();
      await store.saveConversation(conversation());
      await store.saveRunGrant(grant('g1', { runId: 'turn-1', aboutBuilds: true }));
      await store.saveRunGrant(grant('g2', { runId: 'turn-2' }));
      await store.saveRunGrant(grant('g3', { runId: 'turn-3' }));
      const read = (await store.getRunGrant('g2'))!;
      await store.markTurnAboutBuilds('turn-2');
      await store.markTurnAboutBuilds('never');
      await store.saveRunGrant({ ...read, state: 'ended', endedAt: at(2) });
      expect(await store.getRunGrant('g2')).toEqual({ ...read, state: 'ended', endedAt: at(2), aboutBuilds: true });
      expect(await Promise.all(['turn-1', 'turn-2', 'turn-3', 'never'].map((turnId) => store.turnAboutBuilds(turnId)))).toEqual([true, true, false, false]);

      const answer = (runId: string) => store.closeTurn({ ownerId: 'owner-1', conversationId: 'chat-1', runId, now: at(3), reply: { content: runId, at: at(3) } });
      for (const runId of ['turn-1', 'turn-2', 'turn-3', 'never']) await answer(runId);
      expect((await store.getConversation('owner-1', 'chat-1'))!.messages.map((message) => message.aboutBuilds)).toEqual([true, true, undefined, undefined]);
    });

    it('knows no one asked for a run whose grant it does not hold', async () => {
      const store = await make();
      await store.appendTurnLog(turn('turn-1', 1, [started('turn-1', 'koala')]));
      expect(await store.whoseRun('turn-1')).toBeUndefined();
    });

    it('finds the turn a run started in and the agent that ran it', async () => {
      const store = await make();
      await store.appendTurnLog(turn('turn-1', 1, [started('turn-1', 'koala')]));
      await store.appendTurnLog(turn('turn-1', 2, [noticed('child-1', 'before'), started('child-1', 'research', 'turn-1')]));
      await store.appendTurnLog(turn('turn-2', 1, [started('child-2', '', 'turn-2')]));
      expect(await store.runOrigin('owner-1', 'child-1')).toEqual({ turnId: 'turn-1', agentId: 'research' });
      expect(await store.runOrigin('owner-1', 'child-2')).toEqual({ turnId: 'turn-2' });
      expect(await store.runOrigin('owner-2', 'child-1')).toBeUndefined();
      expect(await store.runOrigin('owner-1', 'never')).toBeUndefined();
    });

    it('marks the events of the named types in order, keeping only the fields they carry and a message cut short', async () => {
      const store = await make();
      const long = 'x'.repeat(MARK_MESSAGE_CHARS + 50);
      await store.appendTurnLog(turn('turn-1', 2, [
        { type: 'tool.result', runId: 'child-1', at: at(2), nodeId: 'tools', callId: 'call-1', ok: true, digest: 'done' },
        noticed('child-1', long),
      ]));
      await store.appendTurnLog(turn('turn-1', 1, [
        started('turn-1', 'koala'),
        { type: 'node.entered', runId: 'turn-1', at: at(1), nodeId: 'model' },
        started('child-1', 'research', 'turn-1'),
      ]));
      await store.appendTurnLog(turn('turn-1', 3, [noticed('run-x', 'not mine')], { ownerId: 'owner-2' }));
      expect(await store.getTurnLogMarks('owner-1', 'turn-1', ['run.started', 'notice', 'tool.result'])).toEqual([
        { type: 'run.started', runId: 'turn-1', agentId: 'koala' },
        { type: 'run.started', runId: 'child-1', agentId: 'research', parentRunId: 'turn-1' },
        { type: 'tool.result', runId: 'child-1', callId: 'call-1' },
        { type: 'notice', runId: 'child-1', level: 'warn', message: 'x'.repeat(MARK_MESSAGE_CHARS) },
      ]);
      expect(await store.getTurnLogMarks('owner-1', 'turn-1', [])).toEqual([]);
    });
  });

  describe('run traces and effort', () => {
    it('keeps a run\'s traces in sequence for its owner, replacing one saved again at the same place', async () => {
      const store = await make();
      await store.saveRunTraces([trace('run-1', 2), trace('run-1', 1), trace('run-2', 1)]);
      await store.saveRunTraces([trace('run-1', 2, { durationMs: 99 })]);
      await store.saveRunTraces([]);
      expect(await store.getRunTraces('owner-1', 'run-1')).toEqual([trace('run-1', 1), trace('run-1', 2, { durationMs: 99 })]);
      expect(await store.getRunTraces('owner-2', 'run-1')).toEqual([]);
    });

    it('keeps which copy a run works from, for its owner alone', async () => {
      const store = await make();
      const copy = { runId: 'run-1', ownerId: 'owner-1', copy: 'contents-1', agentSlug: 'koala', procedureId: 'chat' };
      await store.saveCopyOfRun(copy);
      await store.saveCopyOfRun(copy);
      expect(await store.getCopyOfRun('owner-1', 'run-1')).toEqual(copy);
      expect(await store.getCopyOfRun('owner-2', 'run-1')).toBeUndefined();
      expect(await store.getCopyOfRun('owner-1', 'never')).toBeUndefined();
    });

    it('keeps one effort per run and finds it by its run', async () => {
      const store = await make();
      await store.saveRunEffort(effort('run-1'));
      await store.saveRunEffort(effort('run-1', { rounds: 4 }));
      expect(await store.findRunEffort('run-1')).toEqual(effort('run-1', { rounds: 4 }));
      expect(await store.findRunEffort('never')).toBeUndefined();
    });

    it('lists the owner\'s efforts on a procedure newest first, on one model when named', async () => {
      const store = await make();
      await store.saveRunEffort(effort('run-1', { finishedAt: at(1) }));
      await store.saveRunEffort(effort('run-3', { finishedAt: at(3), modelKey: 'model-b' }));
      await store.saveRunEffort(effort('run-2', { finishedAt: at(2) }));
      await store.saveRunEffort(effort('run-4', { procedureId: 'research' }));
      await store.saveRunEffort(effort('run-5', { ownerId: 'owner-2' }));
      expect((await store.getRunEffort('owner-1', 'chat')).map((found) => found.runId)).toEqual(['run-3', 'run-2', 'run-1']);
      expect((await store.getRunEffort('owner-1', 'chat', 'model-a')).map((found) => found.runId)).toEqual(['run-2', 'run-1']);
      expect((await store.getRunEffort('owner-1', 'chat', '')).map((found) => found.runId)).toEqual(['run-3', 'run-2', 'run-1']);
    });

    it('lists at most five hundred efforts', async () => {
      const store = await make();
      await Promise.all(Array.from({ length: 502 }, (_, n) => store.saveRunEffort(effort(`run-${n}`, { finishedAt: new Date(Date.UTC(2026, 9, 1) + n * 1000).toISOString() }))));
      const found = await store.getRunEffort('owner-1', 'chat');
      expect(found).toHaveLength(500);
      expect(found[0]?.runId).toBe('run-501');
    });
  });

  describe('handing runs to another owner', () => {
    it('moves the named runs\' traces, copy, turn log, effort, endings, grants and signals and counts what moved', async () => {
      const store = await make();
      await store.saveRunTraces([trace('run-1', 1), trace('run-1', 2), trace('run-2', 1)]);
      await store.appendTurnLog(turn('run-1', 1, [started('run-1', 'koala')], { ownerId: 'space' }));
      await store.appendTurnLog(turn('run-1', 2, [], { ownerId: 'space' }));
      await store.saveRunTraces([trace('run-1', 3, { ownerId: 'space' }), trace('run-1', 4, { ownerId: 'space' }), trace('run-2', 2, { ownerId: 'space' })]);
      await store.saveRunEffort(effort('run-1', { ownerId: 'space' }));
      await store.saveRunEnded({ runId: 'run-1', ownerId: 'space', ended: { how: 'finished', at: at(1) } });
      await store.saveRunGrant(grant('g1', { ownerId: 'space', runId: 'run-1' }));
      await store.saveCopyOfRun({ runId: 'run-1', ownerId: 'space', copy: 'contents-1', agentSlug: 'koala', procedureId: 'chat' });
      await store.savePoisoningSignal(signal('s1', { ownerId: 'space', runId: 'run-1' }));
      await store.savePoisoningSignal(signal('s2', { ownerId: 'space', runId: 'run-2' }));
      expect(await store.reownRuns('space', 'owner-1', ['run-1'])).toBe(9);
      expect(await store.getCopyOfRun('owner-1', 'run-1')).toMatchObject({ copy: 'contents-1' });
      expect((await store.getRunTraces('owner-1', 'run-1')).map((found) => found.sequence)).toEqual([1, 2, 3, 4]);
      expect(await store.getTurnLog('owner-1', 'run-1', 0)).toHaveLength(2);
      expect(await store.findRunEffort('run-1')).toMatchObject({ ownerId: 'owner-1' });
      expect(await store.getRunEndings('owner-1', ['run-1'])).toHaveLength(1);
      expect(await store.getRunGrant('g1')).toMatchObject({ ownerId: 'owner-1' });
      expect((await store.getPoisoningSignals('owner-1')).map((found) => found.id)).toEqual(['s1']);
      expect(await store.getRunTraces('space', 'run-2')).toHaveLength(1);
    });

    it('moves every run of the owner when none are named, and nothing for an empty list or the same owner', async () => {
      const store = await make();
      await store.saveRunTraces([trace('run-1', 1, { ownerId: 'space' }), trace('run-2', 1, { ownerId: 'space' }), trace('run-3', 1)]);
      expect(await store.reownRuns('space', 'owner-1', [])).toBe(0);
      expect(await store.reownRuns('owner-1', 'owner-1')).toBe(0);
      expect(await store.reownRuns('space', 'owner-1')).toBe(2);
      expect(await store.getRunTraces('owner-1', 'run-2')).toHaveLength(1);
      expect(await store.reownRuns('space', 'owner-1')).toBe(0);
    });
  });

  describe('run grants and endings', () => {
    it('keeps a grant, finds it by id or by its run, and lists a person\'s live ones', async () => {
      const store = await make();
      await store.saveRunGrant(grant('g1'));
      await store.saveRunGrant(grant('g2', { state: 'ended', endedAt: at(2) }));
      await store.saveRunGrant(grant('g3', { personId: 'owner-2' }));
      expect(await store.getRunGrant('g1')).toEqual(grant('g1'));
      expect(await store.getRunGrant('never')).toBeUndefined();
      expect(await store.getRunGrantOfRun('run-g2')).toEqual(grant('g2', { state: 'ended', endedAt: at(2) }));
      expect(await store.getRunGrantOfRun('never')).toBeUndefined();
      expect((await store.getLiveRunGrants('owner-1')).map((found) => found.id)).toEqual(['g1']);
      await store.saveRunGrant(grant('g1', { state: 'revoked', revokedBecause: 'signed-out-everywhere' }));
      expect(await store.getLiveRunGrants('owner-1')).toEqual([]);
    });

    it('keeps each holder\'s run token on its grant, swapped only from the turn it was read at and only while the grant is live, through the grant\'s own saves', async () => {
      const store = await make();
      const token = (key: string, turn: number, access: string) => ({ key, turn, access, refresh: `refresh-${access}`, expiresAt: 1000 * turn });
      await store.saveRunGrant(grant('g1'));
      await store.saveRunGrant(grant('g2'));
      expect(await store.swapRunGrantToken('g1', token('w1', 1, 'a'), 0)).toBe(true);
      expect(await store.swapRunGrantToken('g1', token('w1', 1, 'b'), 0)).toBe(false);
      expect(await store.swapRunGrantToken('g1', token('w1', 2, 'c'), 1)).toBe(true);
      expect(await store.swapRunGrantToken('g1', token('w1', 3, 'd'), 1)).toBe(false);
      expect(await store.swapRunGrantToken('g1', token('w2', 1, 'e'), 0)).toBe(true);
      expect(await store.swapRunGrantToken('g2', token('w1', 1, 'f'), 0)).toBe(true);
      expect(await store.swapRunGrantToken('never', token('w1', 1, 'g'), 0)).toBe(false);
      expect(await store.getRunGrantsHoldingTokens()).toEqual(expect.arrayContaining(['g1', 'g2']));

      await store.saveRunGrant(grant('g1', { state: 'ended', endedAt: at(2) }));
      expect(await store.getRunGrant('g1')).toEqual(grant('g1', { state: 'ended', endedAt: at(2) }));
      expect((await store.getRunGrantTokens('g1')).sort((a, b) => a.key.localeCompare(b.key))).toEqual([token('w1', 2, 'c'), token('w2', 1, 'e')]);
      expect(await store.swapRunGrantToken('g1', token('w1', 3, 'h'), 2)).toBe(false);

      await store.dropRunGrantToken('g1', 'w1');
      expect(await store.getRunGrantTokens('g1')).toEqual([token('w2', 1, 'e')]);
      await store.dropRunGrantToken('g1', 'w2');
      expect(await store.getRunGrantTokens('g1')).toEqual([]);
      expect(await store.getRunGrantTokens('never')).toEqual([]);
      expect(await store.getRunGrantsHoldingTokens()).toEqual(['g2']);
    });

    it('removes a grant issued for a start that never began, leaving every other grant', async () => {
      const store = await make();
      await store.saveRunGrant(grant('g1'));
      await store.saveRunGrant(grant('g2'));
      await store.deleteRunGrant('g2');
      expect(await store.getRunGrant('g2')).toBeUndefined();
      expect(await store.getRunGrantOfRun('run-g2')).toBeUndefined();
      expect((await store.getLiveRunGrants('owner-1')).map((found) => found.id)).toEqual(['g1']);
    });

    it('records how a run ended and its handover together, whichever comes first', async () => {
      const store = await make();
      await store.saveRunHandover('owner-1', 'run-1', { note: 'left halfway', path: 'handover/run-1.md' });
      await store.saveRunEnded({ runId: 'run-1', ownerId: 'owner-1', agentSlug: 'research', depth: 1, ended: { how: 'revoked', revokedBecause: 'account-removed', at: at(3) } });
      await store.saveRunEnded({ runId: 'run-2', ownerId: 'owner-1', ended: { how: 'finished', at: at(4) } });
      await store.saveRunHandover('owner-1', 'run-2', { failed: 'no model' });
      await store.saveRunEnded({ runId: 'run-3', ownerId: 'owner-2', ended: { how: 'failed', reason: 'boom', at: at(5) } });
      const endings = await store.getRunEndings('owner-1', ['run-1', 'run-2', 'run-3']);
      expect(endings).toEqual(expect.arrayContaining([
        { runId: 'run-1', ownerId: 'owner-1', agentSlug: 'research', depth: 1, ended: { how: 'revoked', revokedBecause: 'account-removed', at: at(3) }, handover: { note: 'left halfway', path: 'handover/run-1.md' } },
        { runId: 'run-2', ownerId: 'owner-1', ended: { how: 'finished', at: at(4) }, handover: { failed: 'no model' } },
      ]));
      expect(endings).toHaveLength(2);
      expect(await store.getRunEndings('owner-1', [])).toEqual([]);
    });
  });

  describe('what runs read', () => {
    it('opens a run family\'s reads once, adding each run that opens it and keeping who opened it first', async () => {
      const store = await make();
      expect(await store.openRunReads('family-1', 'owner-1', 'run-1', 'fp-1', at(1))).toEqual({
        key: 'family-1', ownerId: 'owner-1', fpKey: 'fp-1', runs: ['run-1'], classes: [], private: [], outside: [], hosts: [], lastReadAt: at(1),
      });
      await store.openRunReads('family-1', 'owner-2', 'run-1', 'fp-2', at(2));
      expect(await store.openRunReads('family-1', 'owner-2', 'run-2', 'fp-2', at(3))).toEqual({
        key: 'family-1', ownerId: 'owner-1', fpKey: 'fp-1', runs: ['run-1', 'run-2'], classes: [], private: [], outside: [], hosts: [], lastReadAt: at(3),
      });
    });

    it('adds what was read without repeating classes, hosts or runs, and keeps every fingerprint in order', async () => {
      const store = await make();
      await store.openRunReads('family-1', 'owner-1', 'run-1', 'fp-1', at(1));
      await store.addRunReads('family-1', { classes: ['web'], private: [], outside: ['a', 'b'], hosts: ['example.com'] }, at(2));
      await store.addRunReads('family-1', { classes: ['web', 'logs'], private: ['p'], outside: ['b', 'c'], hosts: ['example.com', 'other.org'], readRuns: ['run-9', 'run-9'] }, at(3));
      const [reads] = await store.getRunReadsOfRuns(['run-1']);
      expect(reads).toEqual({
        key: 'family-1', ownerId: 'owner-1', fpKey: 'fp-1', runs: ['run-1'], classes: ['web', 'logs'], private: ['p'], outside: ['a', 'b', 'b', 'c'], hosts: ['example.com', 'other.org'], readRuns: ['run-9'], lastReadAt: at(3),
      });
    });

    it('starts the list of runs read as soon as anything is added', async () => {
      const store = await make();
      await store.openRunReads('family-1', 'owner-1', 'run-1', 'fp-1', at(1));
      await store.addRunReads('family-1', { classes: [], private: [], outside: [], hosts: ['example.com'] }, at(2));
      expect((await store.getRunReadsOfRuns(['run-1']))[0]).toMatchObject({ readRuns: [], hosts: ['example.com'], lastReadAt: at(2) });
    });

    it('changes nothing when nothing was read or the family was never opened', async () => {
      const store = await make();
      await store.openRunReads('family-1', 'owner-1', 'run-1', 'fp-1', at(1));
      await store.addRunReads('family-1', { classes: [], private: [], outside: [], hosts: [], readRuns: [] }, at(5));
      await store.addRunReads('family-2', { classes: ['web'], private: [], outside: [], hosts: [] }, at(5));
      expect(await store.getRunReadsOfRuns(['run-1'])).toEqual([{ key: 'family-1', ownerId: 'owner-1', fpKey: 'fp-1', runs: ['run-1'], classes: [], private: [], outside: [], hosts: [], lastReadAt: at(1) }]);
      expect(await store.getRunReadsOfRuns([])).toEqual([]);
    });

    it('hands back copies of what was read, so changing them changes nothing stored', async () => {
      const store = await make();
      const opened = await store.openRunReads('family-1', 'owner-1', 'run-1', 'fp-1', at(1));
      opened.runs.push('run-x');
      const [found] = await store.getRunReadsOfRuns(['run-1']);
      found!.hosts.push('example.com');
      expect((await store.getRunReadsOfRuns(['run-1']))[0]).toMatchObject({ runs: ['run-1'], hosts: [] });
    });

    it('finds the families any of the named runs belong to', async () => {
      const store = await make();
      await store.openRunReads('family-1', 'owner-1', 'run-1', 'fp-1', at(1));
      await store.openRunReads('family-2', 'owner-1', 'run-2', 'fp-1', at(1));
      await store.openRunReads('family-3', 'owner-1', 'run-3', 'fp-1', at(1));
      expect((await store.getRunReadsOfRuns(['run-1', 'run-3', 'never'])).map((reads) => reads.key).sort()).toEqual(['family-1', 'family-3']);
    });
  });

  describe('poisoning signals', () => {
    it('records a signal once and says whether it was new', async () => {
      const store = await make();
      expect(await store.savePoisoningSignal(signal('s1'))).toBe(true);
      expect(await store.savePoisoningSignal(signal('s1', { said: 'changed' }))).toBe(false);
      expect(await store.getPoisoningSignal('owner-1', 's1')).toEqual(signal('s1'));
      expect(await store.getPoisoningSignal('owner-2', 's1')).toBeUndefined();
      expect(await store.getPoisoningSignal('owner-1', 'never')).toBeUndefined();
    });

    it('lists the owner\'s signals newest first, by state and by run when asked', async () => {
      const store = await make();
      await store.savePoisoningSignal(signal('s1', { at: at(1) }));
      await store.savePoisoningSignal(signal('s3', { at: at(3), runId: 'run-2', state: 'dismissed' }));
      await store.savePoisoningSignal(signal('s2', { at: at(2) }));
      await store.savePoisoningSignal(signal('s4', { at: at(4), ownerId: 'owner-2' }));
      expect((await store.getPoisoningSignals('owner-1')).map((found) => found.id)).toEqual(['s3', 's2', 's1']);
      expect((await store.getPoisoningSignals('owner-1', { state: 'open' })).map((found) => found.id)).toEqual(['s2', 's1']);
      expect((await store.getPoisoningSignals('owner-1', { runIds: ['run-2'] })).map((found) => found.id)).toEqual(['s3']);
      expect(await store.getPoisoningSignals('owner-1', { runIds: [] })).toEqual([]);
    });

    it('changes a signal\'s state for its owner only, keeping why it was dismissed when given', async () => {
      const store = await make();
      await store.savePoisoningSignal(signal('s1'));
      expect(await store.setPoisoningSignalState('owner-2', 's1', 'dismissed', 'not mine')).toBe(false);
      expect(await store.setPoisoningSignalState('owner-1', 'never', 'dismissed')).toBe(false);
      expect(await store.setPoisoningSignalState('owner-1', 's1', 'dismissed', 'a test page')).toBe(true);
      expect(await store.getPoisoningSignal('owner-1', 's1')).toMatchObject({ state: 'dismissed', dismissedBecause: 'a test page' });
      expect(await store.setPoisoningSignalState('owner-1', 's1', 'resolved')).toBe(true);
      expect(await store.getPoisoningSignal('owner-1', 's1')).toMatchObject({ state: 'resolved', dismissedBecause: 'a test page' });
    });

    it('nudges whoever listens as each signal is recorded, so they read the signals nobody was told of yet', async () => {
      const store = await make();
      let nudged!: () => void;
      const recorded = new Promise<void>((resolve) => { nudged = resolve; });
      const watching = store.watchPoisoningSignals(() => nudged());
      await watching.ready;
      await store.savePoisoningSignal(signal('s1'));
      await recorded;
      expect((await store.getUntoldPoisoningSignals()).map((found) => found.id)).toEqual(['s1']);
      await watching.close();
    });

    it('lists every signal nobody was told of yet, oldest first, until it is marked told', async () => {
      const store = await make();
      await store.savePoisoningSignal(signal('s2', { at: at(2), ownerId: 'owner-2' }));
      await store.savePoisoningSignal(signal('s1', { at: at(1) }));
      await store.savePoisoningSignal(signal('s0', { at: at(0), toldAt: at(0) }));
      expect((await store.getUntoldPoisoningSignals()).map((found) => found.id)).toEqual(['s1', 's2']);
      await store.markPoisoningSignalTold('s1', at(5));
      expect((await store.getUntoldPoisoningSignals()).map((found) => found.id)).toEqual(['s2']);
      expect(await store.getPoisoningSignal('owner-1', 's1')).toMatchObject({ toldAt: at(5) });
    });
  });

  describe('built-in and personal definitions', () => {
    it('shows an owner their own and the built-in procedures, and everyone\'s when no owner is named', async () => {
      const store = await make();
      await store.saveProcedure(procedure('chat'));
      await store.saveProcedure(procedure('chat', 'owner-1'));
      await store.saveProcedure(procedure('mine', 'owner-1'));
      await store.saveProcedure(procedure('theirs', 'owner-2'));
      expect(await store.getProcedure('owner-1', 'chat')).toEqual(procedure('chat', 'owner-1'));
      expect(await store.getProcedure('owner-2', 'chat')).toBeUndefined();
      expect(await store.getProcedure('owner-1', 'never')).toBeUndefined();
      expect((await store.getProcedures('owner-1')).map((found) => `${found.ownerId ?? 'builtin'}:${found.id}`).sort()).toEqual(['builtin:chat', 'owner-1:chat', 'owner-1:mine']);
      expect(await store.getProcedures()).toHaveLength(4);
      await store.deleteProcedure('owner-1', 'chat');
      await store.deleteProcedure(undefined, 'chat');
      expect((await store.getProcedures()).map((found) => found.id).sort()).toEqual(['mine', 'theirs']);
    });

    it('shows an owner their own and the built-in agents, keyed by owner and slug', async () => {
      const store = await make();
      await store.saveEnginePersona(persona('koala'));
      await store.saveEnginePersona(persona('koala', 'owner-1'));
      await store.saveEnginePersona({ ...persona('koala', 'owner-1'), version: '2' });
      await store.saveEnginePersona(persona('theirs', 'owner-2'));
      expect((await store.getEnginePersonas('owner-1')).map((found) => `${found.ownerId ?? 'builtin'}:${found.slug}@${found.version}`).sort()).toEqual(['builtin:koala@1', 'owner-1:koala@2']);
      expect(await store.getEnginePersonas()).toHaveLength(3);
      await store.deleteEnginePersona(undefined, 'koala');
      await store.deleteEnginePersona('owner-2', 'theirs');
      expect(await store.getEnginePersonas()).toEqual([{ ...persona('koala', 'owner-1'), version: '2' }]);
    });

    it('shows an owner their own and the built-in tools, keyed by owner and name', async () => {
      const store = await make();
      await store.saveEngineTool(tool('fetch'));
      await store.saveEngineTool(tool('fetch', 'owner-1'));
      await store.saveEngineTool({ ...tool('fetch'), summary: 'changed' });
      await store.saveEngineTool(tool('theirs', 'owner-2'));
      expect(await store.getEngineTools('owner-1')).toEqual(expect.arrayContaining([{ ...tool('fetch'), summary: 'changed' }, tool('fetch', 'owner-1')]));
      expect(await store.getEngineTools('owner-1')).toHaveLength(2);
      expect(await store.getEngineTools()).toHaveLength(3);
      await store.deleteEngineTool('owner-1', 'fetch');
      await store.deleteEngineTool(undefined, 'fetch');
      expect(await store.getEngineTools()).toEqual([tool('theirs', 'owner-2')]);
    });

    it('shows an owner their own and the shared workspace images, keyed by owner and language', async () => {
      const store = await make();
      await store.saveWorkspaceImage(image('node'));
      await store.saveWorkspaceImage(image('python', 'owner-1'));
      await store.saveWorkspaceImage({ ...image('python', 'owner-1'), summary: 'newer' });
      await store.saveWorkspaceImage(image('go', 'owner-2'));
      expect(await store.getWorkspaceImages('owner-1')).toEqual(expect.arrayContaining([image('node'), { ...image('python', 'owner-1'), summary: 'newer' }]));
      expect(await store.getWorkspaceImages('owner-1')).toHaveLength(2);
      expect(await store.getWorkspaceImages()).toHaveLength(3);
      expect(await store.getWorkspaceImages('')).toHaveLength(3);
    });
  });

  describe('the versions of a person\'s definitions', () => {
    it('numbers each one after the highest there has been, or the one it replaces when that is higher, and lists them newest first', async () => {
      const store = await make();
      expect(await store.addDefinitionVersion(kept('research', { name: 'one' }), 5)).toEqual({ ...kept('research', { name: 'one' }), number: 6 });
      expect((await store.addDefinitionVersion(kept('research', { name: 'two', from: 'one', at: at(2) }), 1)).number).toBe(7);
      expect((await store.addDefinitionVersion(kept('chat'), 0)).number).toBe(1);
      expect((await store.addDefinitionVersion(kept('research', { kind: 'agent' }), 0)).number).toBe(1);
      expect((await store.addDefinitionVersion(kept('research', { ownerId: 'owner-2' }), 0)).number).toBe(1);
      expect((await store.getDefinitionVersions('owner-1', 'procedure', 'research')).map((version) => [version.number, version.name, version.from])).toEqual([[7, 'two', 'one'], [6, 'one', undefined]]);
      expect(await store.getDefinitionVersions('owner-1', 'procedure', 'never')).toEqual([]);
    });

    it('goes on counting for something deleted, and says which definitions ever had a version and what the last was', async () => {
      const store = await make();
      await store.saveProcedure(procedure('chat', 'owner-1'));
      await store.addDefinitionVersion(kept('chat', { name: '$first' }), 0);
      await store.deleteProcedure('owner-1', 'chat');
      expect(await store.getDefinitionHeads('owner-1', 'procedure')).toEqual([{ ownerId: 'owner-1', kind: 'procedure', id: 'chat', last: 1, name: '$first', at: at(1) }]);
      expect((await store.addDefinitionVersion(kept('chat'), 0)).number).toBe(2);
      expect(await store.getDefinitionHeads('owner-1', 'agent')).toEqual([]);
      expect(await store.getDefinitionHeads('owner-2', 'procedure')).toEqual([]);
    });

    it('gives saves made at the same time a number each', async () => {
      const store = await make();
      await store.addDefinitionVersion(kept('chat'), 0);
      const numbers = await Promise.all(Array.from({ length: 5 }, async () => (await store.addDefinitionVersion(kept('chat'), 0)).number));
      expect(numbers.sort()).toEqual([2, 3, 4, 5, 6]);
    });

    it('keeps contents once under their name, never changed by another writing the same name, each person their own', async () => {
      const store = await make();
      const contents = { ownerId: 'owner-1', name: 'abc', kind: 'agent' as const, contents: '{"prompt":"one"}' };
      await store.keepDefinitionContents(contents);
      await store.keepDefinitionContents({ ...contents, contents: '{"prompt":"two"}' });
      expect(await store.getDefinitionContents('owner-1', 'abc')).toEqual(contents);
      expect(await store.getDefinitionContents('owner-2', 'abc')).toBeUndefined();
    });

    it('keeps many contents at once, each once under its name, and gives back those asked for by name', async () => {
      const store = await make();
      const one = (name: string, ownerId = 'owner-1') => ({ ownerId, name, kind: 'tool' as const, contents: `{"of":"${name}"}` });
      await store.keepDefinitionContents(one('a'));
      await store.keepAllDefinitionContents([{ ...one('a'), contents: '{"of":"another"}' }, one('b'), one('c'), one('a', 'owner-2')]);
      await store.keepAllDefinitionContents([]);
      expect((await store.getDefinitionContentsNamed('owner-1', ['a', 'c', 'gone'])).sort((x, y) => x.name.localeCompare(y.name))).toEqual([one('a'), one('c')]);
      expect(await store.getDefinitionContentsNamed('owner-2', ['a', 'b'])).toEqual([one('a', 'owner-2')]);
      expect(await store.getDefinitionContentsNamed('owner-1', [])).toEqual([]);
    });

    it('tells whoever follows them of each new version, whole', async () => {
      const store = await make();
      let heard!: (version: DefinitionVersion) => void;
      const told = new Promise<DefinitionVersion>((resolve) => { heard = resolve; });
      const watching = store.watchDefinitionVersions((version) => heard(version));
      await watching.ready;
      await store.addDefinitionVersion(kept('chat'), 0);
      expect(await told).toEqual({ ...kept('chat'), number: 1 });
      await watching.close();
    });
  });

  describe('a person\'s settings and extensions', () => {
    it('keeps one extension settings and one auto mode settings per person', async () => {
      const store = await make();
      expect(await store.getExtensionSettings('owner-1')).toBeUndefined();
      expect(await store.getAutoModeSettings('owner-1')).toBeUndefined();
      await store.saveExtensionSettings({ ownerId: 'owner-1', disabled: ['odoo'], updatedAt: at(1) });
      await store.saveExtensionSettings({ ownerId: 'owner-1', disabled: ['odoo', 'mcp'], updatedAt: at(2) });
      await store.saveAutoModeSettings({ ownerId: 'owner-1', agents: ['executor'], updatedAt: at(3) });
      expect(await store.getExtensionSettings('owner-1')).toEqual({ ownerId: 'owner-1', disabled: ['odoo', 'mcp'], updatedAt: at(2) });
      expect(await store.getAutoModeSettings('owner-1')).toEqual({ ownerId: 'owner-1', agents: ['executor'], updatedAt: at(3) });
      expect(await store.getExtensionSettings('owner-2')).toBeUndefined();
    });

    it('keeps the extensions a person authored, by owner and id', async () => {
      const store = await make();
      await store.saveAuthoredExtension(extension('crm'));
      await store.saveAuthoredExtension({ ...extension('crm'), title: 'CRM' });
      await store.saveAuthoredExtension(extension('crm', 'owner-2'));
      await store.saveAuthoredExtension(extension('mail'));
      expect(await store.getAuthoredExtensions('owner-1')).toEqual(expect.arrayContaining([{ ...extension('crm'), title: 'CRM' }, extension('mail')]));
      expect(await store.getAuthoredExtensions('owner-1')).toHaveLength(2);
      await store.deleteAuthoredExtension('owner-1', 'crm');
      expect(await store.getAuthoredExtensions('owner-1')).toEqual([extension('mail')]);
      expect(await store.getAuthoredExtensions('owner-2')).toEqual([extension('crm', 'owner-2')]);
    });
  });

  describe('MCP requests, hints and action proposals', () => {
    it('lists the owner\'s MCP requests oldest first, in one conversation when named', async () => {
      const store = await make();
      await store.saveMcpRequest(mcpRequest('r2', { createdAt: at(2) }));
      await store.saveMcpRequest(mcpRequest('r1', { createdAt: at(1), conversationId: 'chat-2' }));
      await store.saveMcpRequest(mcpRequest('r3', { createdAt: at(3), ownerId: 'owner-2' }));
      await store.saveMcpRequest(mcpRequest('r2', { createdAt: at(2), status: 'enabled' }));
      expect((await store.getMcpRequests('owner-1')).map((found) => found.id)).toEqual(['r1', 'r2']);
      expect(await store.getMcpRequests('owner-1', 'chat-1')).toEqual([mcpRequest('r2', { createdAt: at(2), status: 'enabled' })]);
      expect(await store.getMcpRequest('owner-1', 'r1')).toEqual(mcpRequest('r1', { createdAt: at(1), conversationId: 'chat-2' }));
      expect(await store.getMcpRequest('owner-2', 'r1')).toBeUndefined();
    });

    it('has no MCP tool hints to give, and forgetting one changes nothing', async () => {
      const store = await make();
      await store.deleteMcpToolHint('owner-1', 'github', 'create_issue');
      expect(await store.getMcpToolHints('owner-1')).toEqual([]);
    });

    it('lists the owner\'s action proposals oldest first, by conversation and tree when named', async () => {
      const store = await make();
      await store.saveActionProposal(proposal('a3', { createdAt: at(3), conversationId: 'chat-1', treeId: 'tree-1' }));
      await store.saveActionProposal(proposal('a1', { createdAt: at(1), conversationId: 'chat-1' }));
      await store.saveActionProposal(proposal('a2', { createdAt: at(2), treeId: 'tree-1' }));
      await store.saveActionProposal(proposal('a4', { createdAt: at(4), ownerId: 'owner-2', conversationId: 'chat-1' }));
      expect((await store.getActionProposals('owner-1')).map((found) => found.id)).toEqual(['a1', 'a2', 'a3']);
      expect((await store.getActionProposals('owner-1', { conversationId: 'chat-1' })).map((found) => found.id)).toEqual(['a1', 'a3']);
      expect((await store.getActionProposals('owner-1', { treeId: 'tree-1' })).map((found) => found.id)).toEqual(['a2', 'a3']);
      expect((await store.getActionProposals('owner-1', { conversationId: 'chat-1', treeId: 'tree-1' })).map((found) => found.id)).toEqual(['a3']);
      await store.saveActionProposal(proposal('a1', { createdAt: at(1), conversationId: 'chat-1', status: 'applied' }));
      expect(await store.getActionProposal('owner-1', 'a1')).toEqual(proposal('a1', { createdAt: at(1), conversationId: 'chat-1', status: 'applied' }));
      expect(await store.getActionProposal('owner-2', 'a1')).toBeUndefined();
    });

    it('moves an action proposal on only from a status named, for its owner only, so of two movers only one wins', async () => {
      const store = await make();
      await store.saveActionProposal(proposal('a1'));
      const applying = proposal('a1', { status: 'applying', updatedAt: at(2) });
      const moves = await Promise.all([store.moveActionProposal(['proposed', 'failed'], applying), store.moveActionProposal(['proposed', 'failed'], proposal('a1', { status: 'rejected' }))]);
      expect(moves.filter(Boolean)).toHaveLength(1);
      const winner = moves[0] ? applying : proposal('a1', { status: 'rejected' });
      expect(await store.getActionProposal('owner-1', 'a1')).toEqual(winner);
      expect(await store.moveActionProposal(['proposed'], proposal('a1', { status: 'applied' }))).toBe(false);
      expect(await store.moveActionProposal([winner.status], proposal('a1', { ownerId: 'owner-2', status: 'applied' }))).toBe(false);
      expect(await store.moveActionProposal(['proposed'], proposal('never'))).toBe(false);
      expect(await store.getActionProposal('owner-1', 'never')).toBeUndefined();
      expect(await store.getActionProposal('owner-1', 'a1')).toEqual(winner);
    });

    it('finds every owner\'s action proposals in one status, oldest first', async () => {
      const store = await make();
      await store.saveActionProposal(proposal('a2', { createdAt: at(2), status: 'applying' }));
      await store.saveActionProposal(proposal('a1', { createdAt: at(1), ownerId: 'owner-2', status: 'applying' }));
      await store.saveActionProposal(proposal('a3', { createdAt: at(3), status: 'failed' }));
      await store.saveActionProposal(proposal('a4', { createdAt: at(4) }));
      expect(await store.getActionProposalsInStatus('applying')).toEqual([
        proposal('a1', { createdAt: at(1), ownerId: 'owner-2', status: 'applying' }),
        proposal('a2', { createdAt: at(2), status: 'applying' }),
      ]);
      expect(await store.getActionProposalsInStatus('rejected')).toEqual([]);
    });

    it('moves an MCP request on only from a status named, for its owner only, so of two movers only one wins', async () => {
      const store = await make();
      await store.saveMcpRequest(mcpRequest('r1'));
      const enabled = mcpRequest('r1', { status: 'enabled', updatedAt: at(2) });
      const dismissed = mcpRequest('r1', { status: 'dismissed', updatedAt: at(2) });
      const moves = await Promise.all([store.moveMcpRequest(['requested'], enabled), store.moveMcpRequest(['requested'], dismissed)]);
      expect(moves.filter(Boolean)).toHaveLength(1);
      expect(await store.getMcpRequest('owner-1', 'r1')).toEqual(moves[0] ? enabled : dismissed);
      await store.saveMcpRequest(mcpRequest('r2'));
      expect(await store.moveMcpRequest(['requested'], mcpRequest('r2', { ownerId: 'owner-2', status: 'enabled' }))).toBe(false);
      expect(await store.moveMcpRequest(['requested'], mcpRequest('never', { status: 'enabled' }))).toBe(false);
      expect(await store.getMcpRequest('owner-1', 'r2')).toEqual(mcpRequest('r2'));
    });
  });

  describe('published workspaces, MCP servers and workspace dependencies', () => {
    it('keeps one published workspace per owner and tree', async () => {
      const store = await make();
      await store.savePublishedWorkspace(published('tree-1'));
      await store.savePublishedWorkspace({ ...published('tree-1'), image: 'registry/tree-1:2' });
      await store.savePublishedWorkspace(published('tree-2'));
      await store.savePublishedWorkspace(published('tree-1', 'owner-2'));
      expect(await store.getPublishedWorkspace('owner-1', 'tree-1')).toEqual({ ...published('tree-1'), image: 'registry/tree-1:2' });
      expect(await store.getPublishedWorkspace('owner-1', 'never')).toBeUndefined();
      expect((await store.getPublishedWorkspaces('owner-1')).map((found) => found.treeId).sort()).toEqual(['tree-1', 'tree-2']);
      await store.deletePublishedWorkspace('owner-1', 'tree-1');
      expect(await store.getPublishedWorkspace('owner-1', 'tree-1')).toBeUndefined();
      expect(await store.getPublishedWorkspace('owner-2', 'tree-1')).toEqual(published('tree-1', 'owner-2'));
    });

    it('lists the owner\'s MCP servers by name and forgets one when deleted', async () => {
      const store = await make();
      await store.saveMcpServer(server('s1', 'playwright'));
      await store.saveMcpServer(server('s2', 'github'));
      await store.saveMcpServer(server('s3', 'Zed'));
      await store.saveMcpServer(server('s4', 'another', 'owner-2'));
      await store.saveMcpServer({ ...server('s1', 'playwright'), notes: 'for browser checks' });
      expect((await store.getMcpServers('owner-1')).map((found) => found.name)).toEqual(['Zed', 'github', 'playwright']);
      expect((await store.getMcpServers('owner-1'))[2]).toEqual({ ...server('s1', 'playwright'), notes: 'for browser checks' });
      await store.deleteMcpServer('owner-1', 's2');
      expect((await store.getMcpServers('owner-1')).map((found) => found.id)).toEqual(['s3', 's1']);
    });

    it('lists the owner\'s workspace dependencies by name and forgets one when deleted', async () => {
      const store = await make();
      await store.saveWorkspaceDependency(dependency('jq'));
      await store.saveWorkspaceDependency(dependency('chromium'));
      await store.saveWorkspaceDependency({ ...dependency('jq'), summary: 'newer' });
      await store.saveWorkspaceDependency(dependency('go', 'owner-2'));
      expect(await store.getWorkspaceDependencies('owner-1')).toEqual([dependency('chromium'), { ...dependency('jq'), summary: 'newer' }]);
      await store.deleteWorkspaceDependency('owner-1', 'jq');
      expect((await store.getWorkspaceDependencies('owner-1')).map((found) => found.name)).toEqual(['chromium']);
    });
  });

  describe('tool grants', () => {
    it('lists the owner\'s grants by when they were granted, those with no time first', async () => {
      const store = await make();
      await store.saveToolGrant(toolGrant('koala', 'b-tool', { grantedAt: at(2) }));
      await store.saveToolGrant(toolGrant('koala', 'a-tool', { grantedAt: at(2) }));
      await store.saveToolGrant(toolGrant('research', 'z-tool'));
      await store.saveToolGrant(toolGrant('koala', 'c-tool', { grantedAt: at(1) }));
      await store.saveToolGrant(toolGrant('koala', 'other', { ownerId: 'owner-2' }));
      expect((await store.getToolGrants('owner-1')).map((found) => found.tool)).toEqual(['z-tool', 'c-tool', 'a-tool', 'b-tool']);
    });

    it('keeps a server grant apart from a tool grant of the same name', async () => {
      const store = await make();
      await store.saveToolGrant(toolGrant('koala', 'github'));
      await store.saveToolGrant(toolGrant('koala', 'github', { kind: 'server' }));
      await store.saveToolGrant(toolGrant('koala', 'github', { kind: 'tool', revoked: true }));
      expect(await store.getToolGrants('owner-1')).toEqual(expect.arrayContaining([toolGrant('koala', 'github', { kind: 'tool', revoked: true }), toolGrant('koala', 'github', { kind: 'server' })]));
      expect(await store.getToolGrants('owner-1')).toHaveLength(2);
      await store.deleteToolGrant('owner-1', 'koala', 'github', 'server');
      expect(await store.getToolGrants('owner-1')).toEqual([toolGrant('koala', 'github', { kind: 'tool', revoked: true })]);
      await store.deleteToolGrant('owner-1', 'koala', 'github');
      expect(await store.getToolGrants('owner-1')).toEqual([]);
    });

    it('keeps a hand-off grant apart from a tool grant of the same name, and deletes it by its kind', async () => {
      const store = await make();
      await store.saveToolGrant(toolGrant('koala', 'research'));
      await store.saveToolGrant(toolGrant('koala', 'research', { kind: 'agent', revoked: true }));
      expect(await store.getToolGrants('owner-1')).toHaveLength(2);
      expect(await store.deleteToolGrantsFor('owner-1', { tool: 'research', kind: 'tool' })).toBe(1);
      expect(await store.getToolGrants('owner-1')).toEqual([toolGrant('koala', 'research', { kind: 'agent', revoked: true })]);
      await store.deleteToolGrant('owner-1', 'koala', 'research', 'agent');
      expect(await store.getToolGrants('owner-1')).toEqual([]);
    });

    it('deletes the grants that match an agent, a tool and a kind, for one owner or all, and counts them', async () => {
      const store = await make();
      await store.saveToolGrant(toolGrant('koala', 'fetch'));
      await store.saveToolGrant(toolGrant('koala', 'github', { kind: 'server' }));
      await store.saveToolGrant(toolGrant('research', 'fetch', { kind: 'tool' }));
      await store.saveToolGrant(toolGrant('koala', 'fetch', { ownerId: 'owner-2' }));
      await store.saveToolGrant(toolGrant('koala', 'github', { ownerId: 'owner-2', kind: 'server' }));
      expect(await store.deleteToolGrantsFor('owner-1', { agent: 'koala', kind: 'tool' })).toBe(1);
      expect(await store.deleteToolGrantsFor(undefined, { tool: 'github', kind: 'server' })).toBe(2);
      expect(await store.deleteToolGrantsFor('owner-1', { tool: 'fetch' })).toBe(1);
      expect(await store.getToolGrants('owner-1')).toEqual([]);
      expect(await store.deleteToolGrantsFor(undefined, {})).toBe(1);
      expect(await store.getToolGrants('owner-2')).toEqual([]);
    });
  });
}
