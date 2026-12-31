import { Router } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { AttachableFile } from '../lib/attachments.js';
import type { Conversation } from '../lib/conversations.js';
import { projectsOnly } from '../../platform/middleware/projects-only.js';
import { TEST_USER } from '../../platform/routes/test-harness.js';
import { COLLABORATOR_REACHES } from '../../projects/lib/collaborator-reaches.js';
import { routesInProcess, type InProcessRoutes } from '../../platform/testing/routes.js';
import { conversationsRouter, type ConversationsRouterDeps } from './conversations.js';

type Workspaces = NonNullable<ConversationsRouterDeps['workspaces']>;
type Turns = NonNullable<ConversationsRouterDeps['turns']>;

const chat = (over: Partial<Conversation> = {}): Conversation => ({ id: 'c1', ownerId: TEST_USER.id, title: 'Chat', messages: [], createdAt: 'a', updatedAt: 'a', ...over });

let app: InProcessRoutes;
let workspaces: ReturnType<typeof mock<Required<Workspaces>>>;
let turns: ReturnType<typeof mock<Turns>>;
let posted: string[];
let changed: string[];
let read: string[];
let binding: Record<string, string> | undefined;
let attachable: Record<string, AttachableFile> = {};

const mount = (drop: readonly (keyof ConversationsRouterDeps)[] = []) => routesInProcess({
  prefix: '/api',
  router: (db) => {
    const deps: ConversationsRouterDeps = {
    db,
    ownedConversations: async (userId) => (await db.engine.getConversations()).filter((one) => one.ownerId === userId),
    ownedTrees: async (userId) => (await db.projects.getTrees()).filter((tree) => tree.ownerId === userId),
    ownedProjects: async (userId) => (await db.projects.getProjects()).filter((project) => project.ownerId === userId),
    workspaces,
    turns,
    posted: (ownerId, conversationId, projectId) => { posted.push(`${ownerId}/${conversationId}${projectId ? ` in ${projectId}` : ''}`); },
    changed: (ownerId, conversationId, projectId) => { changed.push(`${ownerId}/${conversationId}${projectId ? ` in ${projectId}` : ''}`); },
    read: (personId, conversationId, projectId) => { read.push(`${personId} read ${conversationId}${projectId ? ` in ${projectId}` : ''}`); },
    binding: async () => binding,
    attachable: async (ownerId, fileId) => attachable[`${ownerId}:${fileId}`],
    };
    for (const key of drop) Reflect.deleteProperty(deps, key);
    return Router().use('/conversations', conversationsRouter(deps));
  },
});

const guarded = async (): Promise<InProcessRoutes> => {
  const { db } = app;
  return routesInProcess({
    prefix: '/api',
    db,
    router: () => Router().use(projectsOnly(COLLABORATOR_REACHES, 'ann')).use('/conversations', conversationsRouter({ db, ownedConversations: async (userId) => (await db.engine.getConversations()).filter((one) => one.ownerId === userId) })),
  });
};

beforeEach(async () => {
  workspaces = mock<Required<Workspaces>>();
  turns = mock<Turns>();
  turns.settle.mockImplementation(async (conversation) => conversation);
  posted = [];
  changed = [];
  read = [];
  binding = undefined;
  attachable = {};
  app = await mount();
});

describe('creating, listing and reading conversations', () => {
  it('creates a conversation of the person\'s own, titled from what they said', async () => {
    const created = await app.post<Conversation>('/api/conversations', { title: 'My Custom Thread' });
    expect(created).toMatchObject({ status: 200, data: { ownerId: TEST_USER.id, title: 'My Custom Thread', messages: [] } });
    expect(await app.db.engine.getConversation(TEST_USER.id, created.data.id)).toMatchObject({ title: 'My Custom Thread' });
  });

  it('lists the person\'s conversations newest first with how many messages each holds, and none of anyone else\'s', async () => {
    await app.db.engine.saveConversation(chat({ id: 'old', updatedAt: '2026-01-01', messages: [{ role: 'user', content: 'hi' } as Conversation['messages'][number]] }));
    await app.db.engine.saveConversation(chat({ id: 'new', updatedAt: '2026-02-01' }));
    await app.db.engine.saveConversation(chat({ id: 'theirs', ownerId: 'someone-else' }));
    const listed = await app.get<{ id: string; messageCount: number; messages?: unknown }[]>('/api/conversations');
    expect(listed.data.map((one) => [one.id, one.messageCount])).toEqual([['new', 0], ['old', 1]]);
    expect(listed.data[0]).not.toHaveProperty('messages');
  });

  it('reads one, settling a turn under way first, and says when it is not theirs', async () => {
    await app.db.engine.saveConversation(chat({ liveTurn: { runId: 'r1', startedAt: 'then' } }));
    turns.settle.mockImplementation(async (conversation) => ({ ...conversation, title: 'settled' }));
    expect(await app.get('/api/conversations/c1')).toMatchObject({ status: 200, data: { id: 'c1', title: 'settled' } });
    await app.db.engine.saveConversation(chat({ id: 'theirs', ownerId: 'someone-else' }));
    expect(await app.get('/api/conversations/theirs')).toMatchObject({ status: 404, data: { error: 'No such conversation' } });
  });

  it('reads one as it is where no turns are settled', async () => {
    const plain = await mount(['turns']);
    await plain.db.engine.saveConversation(chat());
    expect((await plain.get('/api/conversations/c1')).data).toMatchObject({ id: 'c1' });
  });

});

describe('how far someone has read a room', () => {
  const ANN = { id: 'ann', email: 'ann@example.com' };
  const BO = { id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] };
  const posted = (id: string, author: string): Conversation['messages'][number] => ({ id, role: 'user', author: { kind: 'person', id: author }, content: id, at: `2026-12-28T10:00:0${id.slice(-1)}.000Z` });
  const live = (id: string): Conversation['messages'][number] => ({ id, role: 'notice', author: { kind: 'platform' }, content: 'Live', at: 'x', notice: { key: id, kind: 'release-live', text: 'Live', refs: {}, actions: [] } });
  const AT = '/api/conversations/channel-p1/read';
  const reads = async (personId: string) => (await app.db.engine.getRoomReads(personId)).map(({ conversationId, through }) => [conversationId, through]);

  beforeEach(async () => {
    await app.db.engine.saveConversation(chat({ id: 'channel-p1', ownerId: 'ann', kind: 'channel', projectId: 'p1', messages: [posted('m1', 'ann'), posted('m2', 'bo')] }));
    await app.db.projects.saveProjectInfo({ id: 'p1', name: 'p1', ownerId: 'ann', appType: 'local', createdAt: 'now' });
    app.setUser(BO);
  });

  it('is kept for them up to the message they saw, tells their other pages, and says nothing of a first visit', async () => {
    expect(await app.post(AT, { upTo: 'm1' })).toMatchObject({ status: 200, data: {} });
    expect((await app.post(AT, { upTo: 'm1' })).data).toEqual({});
    expect(await reads('bo')).toEqual([['channel-p1', 1]]);
    expect(await reads('ann')).toEqual([]);
    expect(read).toEqual(['bo read channel-p1 in p1']);
  });

  it('answers what was said since they were last there: when that was, how much, and where it starts', async () => {
    await app.post(AT, { upTo: 'm2' });
    const [before] = await app.db.engine.getRoomReads('bo');
    for (const message of [posted('m3', 'bo'), live('n4'), posted('m5', 'ann'), posted('m6', 'ann')]) await app.db.engine.appendMessage('ann', 'channel-p1', message);
    app.setUser({ ...BO, collaboratesOn: [{ project: 'p1', minus: ['see-builds'] }] });
    expect(await app.post(AT, { upTo: 'm6' })).toMatchObject({ status: 200, data: { since: { at: before!.seenAt, messageId: 'm5', messages: 2 } } });
    expect((await app.post(AT, { upTo: 'm6' })).data).toEqual({});
    expect(read).toHaveLength(2);
  });

  it('is only that they came by when the room holds nothing yet', async () => {
    await app.db.engine.saveConversation(chat({ id: 'thread', ownerId: 'ann', projectId: 'p1' }));
    expect((await app.post('/api/conversations/thread/read', {})).status).toBe(200);
    expect(await reads('bo')).toEqual([['thread', 0]]);
  });

  it('is refused for a room they are not in, and for a message that is not there', async () => {
    expect(await app.post(AT, { upTo: 'nope' })).toMatchObject({ status: 404, data: { error: 'No such message' } });
    app.setUser({ id: 'cy', email: 'cy@example.com', collaboratesOn: ['p2'] });
    expect(await app.post(AT, { upTo: 'm1' })).toMatchObject({ status: 404, data: { error: 'No such conversation' } });
    expect([await reads('bo'), await reads('cy'), read]).toEqual([[], [], []]);
  });

  it('needs only that they may see the project, and is let through the guard of the owner\'s Koala', async () => {
    const koala = await guarded();
    koala.setUser({ ...BO, collaboratesOn: [{ project: 'p1', minus: ['message'] }] });
    expect((await koala.post(AT, { upTo: 'm2' })).status).toBe(200);
    expect(await reads('bo')).toEqual([['channel-p1', 2]]);
    app.setUser(ANN);
    expect((await app.post(AT, { upTo: 'm2' })).status).toBe(200);
    expect(await reads('ann')).toEqual([['channel-p1', 2]]);
  });
});

describe('a project\'s conversations, for someone the owner put on the project', () => {
  it('opens the project\'s channel and its threads, and none of the owner\'s other chats or another project\'s', async () => {
    await app.db.engine.saveConversation(chat({ id: 'channel-p1', ownerId: 'ann', kind: 'channel', projectId: 'p1' }));
    await app.db.engine.saveConversation(chat({ id: 'thread-p1', ownerId: 'ann', projectId: 'p1' }));
    await app.db.engine.saveConversation(chat({ id: 'private', ownerId: 'ann' }));
    await app.db.engine.saveConversation(chat({ id: 'channel-p2', ownerId: 'ann', kind: 'channel', projectId: 'p2' }));
    for (const id of ['p1', 'p2']) await app.db.projects.saveProjectInfo({ id, name: id, ownerId: 'ann', appType: 'local', createdAt: 'now' });
    app.setUser({ id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] });
    expect(await app.get('/api/conversations/channel-p1')).toMatchObject({ status: 200, data: { id: 'channel-p1', ownerId: 'ann' } });
    expect(await app.get('/api/conversations/thread-p1')).toMatchObject({ status: 200, data: { id: 'thread-p1' } });
    expect((await app.get('/api/conversations/private')).status).toBe(404);
    expect((await app.get('/api/conversations/channel-p2')).status).toBe(404);
  });
});

describe('a room\'s build notices, read by role', () => {
  const kinds = async (id: string): Promise<string[]> =>
    (await app.get<Conversation>(`/api/conversations/${id}`)).data.messages.map((message) => message.notice?.kind ?? message.content);

  beforeEach(async () => {
    const notice = (kind: 'preview-ready' | 'release-live' | 'release-failed' | 'client-database-awaited' | 'tree-quiet'): Conversation['messages'][number] =>
      ({ role: 'notice', author: { kind: 'platform' }, content: kind, at: 't', notice: { key: kind, kind, text: kind, refs: { projectId: 'p1' }, actions: [] } });
    const messages: Conversation['messages'] = [
      { role: 'user', author: { kind: 'person', id: 'ann' }, content: 'shipping today', at: 't' },
      notice('preview-ready'), notice('release-live'), notice('release-failed'), notice('client-database-awaited'), notice('tree-quiet'),
    ];
    await app.db.engine.saveConversation(chat({ id: 'channel-p1', ownerId: 'ann', kind: 'channel', projectId: 'p1', messages }));
    await app.db.engine.saveConversation(chat({ id: 'story-l1', ownerId: 'ann', kind: 'item', projectId: 'p1', leafId: 'l1', messages }));
    await app.db.projects.saveProjectInfo({ id: 'p1', name: 'p1', ownerId: 'ann', appType: 'local', createdAt: 'now', roles: [{ id: 'collaborator', name: 'Collaborator', actions: ['message', 'ask', 'work', 'see-builds'], default: true }, { id: 'reviewer', name: 'Reviewer', actions: ['message', 'ask'] }] });
  });

  it('shows every notice to the owner and to someone whose role sees builds', async () => {
    const all = ['shipping today', 'preview-ready', 'release-live', 'release-failed', 'client-database-awaited', 'tree-quiet'];
    app.setUser({ id: 'ann', email: 'ann@example.com' });
    expect(await kinds('channel-p1')).toEqual(all);
    app.setUser({ id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] });
    expect(await kinds('channel-p1')).toEqual(all);
  });

  it('leaves the build and release notices out of every room of the project for someone whose role does not, and keeps what people said and the other notices', async () => {
    app.setUser({ id: 'cy', email: 'cy@example.com', collaboratesOn: [{ project: 'p1', as: 'reviewer' }] });
    expect(await kinds('channel-p1')).toEqual(['shipping today', 'tree-quiet']);
    expect(await kinds('story-l1')).toEqual(['shipping today', 'tree-quiet']);
    app.setUser({ id: 'di', email: 'di@example.com', collaboratesOn: [{ project: 'p1', minus: ['see-builds'] }] });
    expect(await kinds('channel-p1')).toEqual(['shipping today', 'tree-quiet']);
  });
});

describe('Koala\'s answers about builds, read by role', () => {
  const answer = (id: string, over: Partial<Conversation['messages'][number]> = {}): Conversation['messages'][number] =>
    ({ id, role: 'assistant', author: { kind: 'agent', slug: 'koala' }, runId: `run-${id}`, content: `answer ${id}`, at: 't', toolCalls: [{ id: 'c1', name: 'read_tree', args: '{}', ok: true, digest: id }], ...over });

  beforeEach(async () => {
    await app.db.engine.saveConversation(chat({
      id: 'channel-p1', ownerId: 'ann', kind: 'channel', projectId: 'p1',
      messages: [{ id: 'q', role: 'user', author: { kind: 'person', id: 'ann' }, content: 'did the build pass?', at: 't' }, answer('builds', { aboutBuilds: true }), answer('board')],
      compaction: { summary: 'the build failed', through: 2 },
      liveTurn: { runId: 'run-live', startedAt: 't' },
    }));
    await app.db.engine.saveRunGrant({ id: 'g-live', ownerId: 'ann', personId: 'ann', runId: 'run-live', principal: { kind: 'person', id: 'ann', claims: [{ role: 'person' }] }, scope: { conversationId: 'channel-p1' }, startedBy: 'person', state: 'live', issuedAt: 't' });
    await app.db.projects.saveProjectInfo({ id: 'p1', name: 'p1', ownerId: 'ann', appType: 'local', createdAt: 'now', roles: [{ id: 'collaborator', name: 'Collaborator', actions: ['message', 'ask', 'work', 'see-builds'], default: true }, { id: 'reviewer', name: 'Reviewer', actions: ['message', 'ask'] }] });
  });

  const read = async () => (await app.get<Conversation>('/api/conversations/channel-p1')).data;

  it('are whole for the owner and for a role that sees builds, with the run answering now', async () => {
    await app.db.engine.markTurnAboutBuilds('run-live');
    for (const user of [{ id: 'ann', email: 'ann@example.com' }, { id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] }]) {
      app.setUser(user);
      expect((await read()).messages.map((message) => message.content)).toEqual(['did the build pass?', 'answer builds', 'answer board']);
      expect((await read()).liveTurn).toEqual({ runId: 'run-live', startedAt: 't' });
    }
  });

  it('say only that they are about builds to a role that does not see builds, which still reads the question and every other answer', async () => {
    app.setUser({ id: 'cy', email: 'cy@example.com', collaboratesOn: [{ project: 'p1', as: 'reviewer' }] });
    const seen = await read();
    expect(seen.messages.map((message) => message.id)).toEqual(['q', 'builds', 'board']);
    expect(seen.messages[1]).toEqual({ id: 'builds', role: 'assistant', author: { kind: 'agent', slug: 'koala' }, runId: 'run-builds', at: 't', content: '', hidden: 'builds' });
    expect(seen.messages[2]).toMatchObject({ content: 'answer board', toolCalls: [{ name: 'read_tree' }] });
    expect(JSON.stringify(seen)).not.toContain('the build failed');
    expect(seen.liveTurn).toEqual({ runId: 'run-live', startedAt: 't' });
    await app.db.engine.markTurnAboutBuilds('run-live');
    expect((await read()).liveTurn).toEqual({ runId: 'run-live', startedAt: 't', hidden: 'builds' });
  });

  it('take no reaction from a role that does not see them, as if they were not there', async () => {
    app.setUser({ id: 'cy', email: 'cy@example.com', collaboratesOn: [{ project: 'p1', as: 'reviewer' }] });
    expect(await app.put('/api/conversations/channel-p1/messages/builds/reactions/👍', {})).toMatchObject({ status: 404, data: { error: 'No such message' } });
    expect((await app.put('/api/conversations/channel-p1/messages/board/reactions/👍', {})).status).toBe(200);
  });
});

describe('a conversation bound to something', () => {
  it('binds to a tree the person owns, and refuses one they do not', async () => {
    await app.db.projects.saveTree({ id: 'mine', ownerId: TEST_USER.id, name: 'Mine', type: 'software', projectIds: [], createdAt: 'a', updatedAt: 'a' });
    await app.db.projects.saveTree({ id: 'theirs', ownerId: 'someone-else', name: 'Theirs', type: 'software', projectIds: [], createdAt: 'a', updatedAt: 'a' });
    expect(await app.post('/api/conversations', { title: 'Grow it', treeId: 'mine' })).toMatchObject({ status: 200, data: { treeId: 'mine' } });
    expect((await app.post('/api/conversations', { treeId: 'theirs' })).status).toBe(404);
    expect((await app.post('/api/conversations', { treeId: 'nowhere' })).status).toBe(404);
  });

  it('carries the project of the tree it is bound to, so the people on that project reach it as one of its rooms', async () => {
    await app.db.projects.saveTree({ id: 'homed', ownerId: TEST_USER.id, name: 'Homed', type: 'software', projectIds: ['p-homed'], createdAt: 'a', updatedAt: 'a' });
    const made = await app.post('/api/conversations', { title: 'Pricing ideas', treeId: 'homed' });
    expect(made).toMatchObject({ status: 200, data: { treeId: 'homed', projectId: 'p-homed' } });
    expect((await app.db.engine.getConversation(TEST_USER.id, (made.data as { id: string }).id))?.projectId).toBe('p-homed');
  });

  it('binds to a project the person owns, never to one they do not, and never to a tree and a project at once', async () => {
    await app.db.projects.saveProjectInfo({ id: 'p-mine', name: 'mine', ownerId: TEST_USER.id, appType: 'local', createdAt: 'now' } as never);
    await app.db.projects.saveProjectInfo({ id: 'p-theirs', name: 'theirs', ownerId: 'someone-else', appType: 'local', createdAt: 'now' } as never);
    expect(await app.post('/api/conversations', { projectId: 'p-mine' })).toMatchObject({ status: 200, data: { projectId: 'p-mine' } });
    expect((await app.post('/api/conversations', { projectId: 'p-theirs' })).status).toBe(404);
    expect(await app.post('/api/conversations', { projectId: 'p-mine', treeId: 'mine' })).toMatchObject({ status: 400, data: { error: 'A conversation is about a tree or a project, not both' } });
  });

  it('refuses a tree or a project where the router has no way to find the person\'s own', async () => {
    const bare = await mount(['ownedTrees', 'ownedProjects']);
    expect((await bare.post('/api/conversations', { treeId: 't' })).status).toBe(404);
    expect((await bare.post('/api/conversations', { projectId: 'p' })).status).toBe(404);
  });
});

describe('posting in a channel', () => {
  it('posts a message the person wrote, tells the process it landed, and answers 201', async () => {
    await app.db.engine.saveConversation(chat({ kind: 'channel', projectId: 'p1' }));
    const sent = await app.post<{ message: { content: string } }>('/api/conversations/c1/messages', { content: 'ship it' });
    expect(sent).toMatchObject({ status: 201, data: { message: { content: 'ship it' } } });
    expect(posted).toEqual([`${TEST_USER.id}/c1 in p1`]);
    expect((await app.db.engine.getConversation(TEST_USER.id, 'c1'))?.messages).toHaveLength(1);
  });

  it('refuses a conversation that is not a channel, one that is not theirs, and a message with nothing in it', async () => {
    await app.db.engine.saveConversation(chat());
    expect(await app.post('/api/conversations/c1/messages', { content: 'hi' })).toMatchObject({ status: 409 });
    await app.db.engine.saveConversation(chat({ id: 'ch', kind: 'channel' }));
    expect((await app.post('/api/conversations/ch/messages', { content: '  ' })).status).toBe(400);
    await app.db.engine.saveConversation(chat({ id: 'theirs', ownerId: 'someone-else', kind: 'channel' }));
    expect((await app.post('/api/conversations/theirs/messages', { content: 'hi' })).status).toBe(404);
    expect(posted).toEqual([]);
  });

  it('refuses an attachment the person does not keep, or one kept in a project that is not theirs', async () => {
    await app.db.engine.saveConversation(chat({ kind: 'channel' }));
    attachable = { [`${TEST_USER.id}:f9`]: { id: 'f9', path: 'a.md', size: 1, contentType: 'text/plain', projectId: 'nope' } };
    const refused = await app.post('/api/conversations/c1/messages', { content: 'see', attachments: [{ fileId: 'f9' }] });
    expect(refused).toMatchObject({ status: 400, data: { error: 'f9 is kept in a project that is not yours' } });
    expect(await app.post('/api/conversations/c1/messages', { content: 'see', attachments: [{ fileId: 'theirs' }] })).toMatchObject({ status: 400, data: { error: 'theirs is not a file you keep' } });
  });
});

describe('attaching files in a channel', () => {
  it('keeps an attachment from a project the person owns, named with the project', async () => {
    await app.db.engine.saveConversation(chat({ kind: 'channel' }));
    await app.db.projects.saveProjectInfo({ id: 'p-mine', name: 'Shop', ownerId: TEST_USER.id, appType: 'local', createdAt: 'now' } as never);
    attachable = { [`${TEST_USER.id}:f1`]: { id: 'f1', path: 'chats/c1/a.md', size: 1, contentType: 'text/markdown', projectId: 'p-mine' } };
    const sent = await app.post<{ message: { attachments?: unknown[] } }>('/api/conversations/c1/messages', { content: 'see', attachments: [{ fileId: 'f1' }] });
    expect(sent).toMatchObject({ status: 201, data: { message: { attachments: [{ fileId: 'f1', name: 'a.md', size: 1, type: 'text/markdown', project: { id: 'p-mine', name: 'Shop' } }] } } });
  });

  it('refuses attachments where no files can be reached', async () => {
    const without = await mount(['attachable']);
    await without.db.engine.saveConversation(chat({ kind: 'channel' }));
    expect(await without.post('/api/conversations/c1/messages', { content: 'see', attachments: [{ fileId: 'f1' }] })).toMatchObject({ status: 400, data: { error: 'files cannot be attached to a message here' } });
  });
});

describe('deleting a conversation', () => {
  it('saves its workspace first, then deletes it', async () => {
    await app.db.engine.saveConversation(chat());
    expect(await app.delete('/api/conversations/c1')).toMatchObject({ status: 200, data: { success: true } });
    expect(workspaces.conclude).toHaveBeenCalledWith(TEST_USER.id, 'c1');
    expect(await app.db.engine.getConversation(TEST_USER.id, 'c1')).toBeUndefined();
  });

  it('keeps the conversation when its workspace could not be saved', async () => {
    await app.db.engine.saveConversation(chat());
    workspaces.conclude.mockRejectedValue(new Error('Pushing to koala-u1/research-x failed: Gitea is down'));
    expect(await app.delete('/api/conversations/c1')).toMatchObject({ status: 500, data: { error: 'Pushing to koala-u1/research-x failed: Gitea is down' } });
    expect(await app.db.engine.getConversation(TEST_USER.id, 'c1')).toBeDefined();
  });

  it('says when it is not theirs', async () => {
    await app.db.engine.saveConversation(chat({ id: 'theirs', ownerId: 'someone-else' }));
    expect((await app.delete('/api/conversations/theirs')).status).toBe(404);
    expect(workspaces.conclude).not.toHaveBeenCalled();
  });
});

describe('the picks a chat keeps', () => {
  it('patches the pinned model and agent, strips them with null, and rejects an empty patch', async () => {
    await app.db.engine.saveConversation(chat());
    const patched = await app.patch<Conversation>('/api/conversations/c1', { modelId: 'heron-70b', agentSlug: 'heron', modelReach: 'chat' });
    expect(patched.data).toMatchObject({ modelId: 'heron-70b', agentSlug: 'heron', modelReach: 'chat' });
    expect(await app.db.engine.getConversation(TEST_USER.id, 'c1')).toMatchObject({ modelId: 'heron-70b', agentSlug: 'heron' });

    const cleared = await app.patch<Record<string, unknown>>('/api/conversations/c1', { modelId: null, agentSlug: null, modelReach: null });
    expect(cleared.data).not.toHaveProperty('modelId');
    expect(cleared.data).not.toHaveProperty('agentSlug');
    expect(cleared.data).not.toHaveProperty('modelReach');
    expect(await app.patch('/api/conversations/c1', {})).toMatchObject({ status: 400, data: { error: 'Nothing to update' } });
    expect((await app.patch('/api/conversations/c1', { modelReach: 'everyone' })).status).toBe(400);
  });

  it('changes only the picks, so a message posted at that moment stays', async () => {
    await app.db.engine.saveConversation(chat());
    const stale = await app.db.engine.getConversations();
    await app.db.engine.appendMessage(TEST_USER.id, 'c1', { id: 'm1', role: 'user', content: 'meanwhile', at: 'b' });
    vi.spyOn(app.db.engine, 'getConversations').mockResolvedValueOnce(stale);
    expect(await app.patch('/api/conversations/c1', { modelId: 'heron-70b' })).toMatchObject({ status: 200, data: { modelId: 'heron-70b' } });
    expect(await app.db.engine.getConversation(TEST_USER.id, 'c1')).toMatchObject({ modelId: 'heron-70b', messages: [{ content: 'meanwhile' }] });
  });

  it('hides a conversation that is not theirs or not there', async () => {
    await app.db.engine.saveConversation(chat({ id: 'theirs', ownerId: 'someone-else' }));
    expect((await app.patch('/api/conversations/theirs', { modelId: 'x' })).status).toBe(404);
    expect((await app.patch('/api/conversations/never', { modelId: 'x' })).status).toBe(404);
  });
});

describe('what Koala sees in a conversation, and its workspace', () => {
  it('shows what Koala is handed on each message, formatted, for a conversation bound to something', async () => {
    await app.db.engine.saveConversation(chat());
    binding = { projectId: 'p1', project: 'Project "Bare" (p1)' };
    const context = await app.get<{ given: Record<string, string>; text: string }>('/api/conversations/c1/context');
    expect(context).toMatchObject({ status: 200, data: { given: binding, text: 'projectId: p1\n\nproject: Project "Bare" (p1)' } });
  });

  it('shows nothing for a conversation bound to nothing, and hides one that is not theirs', async () => {
    await app.db.engine.saveConversation(chat());
    await app.db.engine.saveConversation(chat({ id: 'theirs', ownerId: 'someone-else' }));
    expect((await app.get('/api/conversations/c1/context')).data).toEqual({ given: {}, text: '' });
    expect((await app.get('/api/conversations/theirs/context')).status).toBe(404);
    expect((await app.get('/api/conversations/nope/context')).status).toBe(404);
  });

  it('says whether its workspace is running or parked', async () => {
    await app.db.engine.saveConversation(chat());
    workspaces.state.mockResolvedValue('parked');
    expect(await app.get('/api/conversations/c1/workspace')).toMatchObject({ status: 200, data: { state: 'parked' } });
    expect((await app.get('/api/conversations/nope/workspace')).status).toBe(404);
  });

  it('says it keeps no workspaces where the router has no way to ask', async () => {
    const bare = await mount(['workspaces']);
    await bare.db.engine.saveConversation(chat());
    expect(await bare.get('/api/conversations/c1/workspace')).toMatchObject({ status: 404, data: { error: 'This server keeps no conversation workspaces' } });
    expect((await bare.delete('/api/conversations/c1')).status).toBe(200);
  });
});

describe('a collaborator in the channel of a project they are on', () => {
  const BO = { id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] };

  beforeEach(async () => {
    await app.db.engine.saveConversation(chat({ id: 'channel-p1', ownerId: 'ann', kind: 'channel', projectId: 'p1' }));
    await app.db.projects.saveProjectInfo({ id: 'p1', name: 'Shop', ownerId: 'ann', appType: 'local', createdAt: 'now' } as never);
  });

  it('posts in it as themselves, into the owner\'s channel, and the project hears it', async () => {
    app.setUser(BO);
    expect(await app.post('/api/conversations/channel-p1/messages', { content: 'looks good' })).toMatchObject({ status: 201, data: { message: { content: 'looks good', author: { kind: 'person', id: 'bo' } } } });
    expect(posted).toEqual(['ann/channel-p1 in p1']);
    expect((await app.db.engine.getConversation('ann', 'channel-p1'))?.messages).toMatchObject([{ author: { id: 'bo' }, content: 'looks good' }]);
  });

  it('attaches a file kept in the project\'s files, and refuses one kept anywhere else', async () => {
    attachable = {
      'ann:f1': { id: 'f1', path: 'chats/channel-p1/plan.md', size: 3, contentType: 'text/markdown', projectId: 'p1' },
      'ann:f2': { id: 'f2', path: 'notes.md', size: 3, contentType: 'text/markdown' },
    };
    app.setUser(BO);
    expect(await app.post('/api/conversations/channel-p1/messages', { content: 'see', attachments: [{ fileId: 'f1' }] })).toMatchObject({ status: 201, data: { message: { attachments: [{ fileId: 'f1', name: 'plan.md', project: { id: 'p1', name: 'Shop' } }] } } });
    expect(await app.post('/api/conversations/channel-p1/messages', { content: 'see', attachments: [{ fileId: 'f2' }] })).toMatchObject({ status: 400, data: { error: 'f2 is not kept in this project\'s files' } });
  });

  it('reads the channel but posts nothing in it when their role does not let them write there, told why', async () => {
    app.setUser({ ...BO, collaboratesOn: [{ project: 'p1', minus: ['message'] }] });
    expect((await app.get('/api/conversations/channel-p1')).status).toBe(200);
    expect(await app.post('/api/conversations/channel-p1/messages', { content: 'hi' })).toMatchObject({ status: 403, data: { error: 'Your role on this project does not let you write in it.' } });
    expect(posted).toEqual([]);
  });

  it('posts nowhere they are not on: another project\'s channel, or the owner\'s own chats', async () => {
    await app.db.engine.saveConversation(chat({ id: 'channel-p2', ownerId: 'ann', kind: 'channel', projectId: 'p2' }));
    await app.db.engine.saveConversation(chat({ id: 'private', ownerId: 'ann', kind: 'channel' }));
    app.setUser(BO);
    expect((await app.post('/api/conversations/channel-p2/messages', { content: 'hi' })).status).toBe(404);
    expect((await app.post('/api/conversations/private/messages', { content: 'hi' })).status).toBe(404);
    expect(posted).toEqual([]);
  });

  it('shows each message with its author\'s address to anyone but its author', async () => {
    await app.db.accounts.saveUser({ id: 'ann', email: 'ann@example.com' } as never);
    await app.db.accounts.saveUser({ id: 'bo', email: 'bo@example.com' } as never);
    await app.db.engine.appendMessage('ann', 'channel-p1', { role: 'user', author: { kind: 'person', id: 'ann' }, content: 'first', at: '1' });
    await app.db.engine.appendMessage('ann', 'channel-p1', { role: 'user', author: { kind: 'person', id: 'bo' }, content: 'second', at: '2' });
    await app.db.engine.appendMessage('ann', 'channel-p1', { role: 'user', author: { kind: 'person', id: 'gone' }, content: 'third', at: '3' });
    const shown = async () => (await app.get<{ messages: { content: string; authorName?: string }[] }>('/api/conversations/channel-p1')).data.messages.map((message) => [message.content, message.authorName]);
    app.setUser(BO);
    expect(await shown()).toEqual([['first', 'ann@example.com'], ['second', undefined], ['third', 'Someone']]);
    app.setUser({ id: 'ann', email: 'ann@example.com' });
    expect(await shown()).toEqual([['first', undefined], ['second', 'bo@example.com'], ['third', 'Someone']]);
    await app.db.accounts.savePersonFromRoot({ id: 'cy', email: 'bo@example.com' }, '2026-12-27T00:00:00.000Z');
    expect(await shown()).toEqual([['first', undefined], ['second', 'Someone'], ['third', 'Someone']]);
  });
});

describe('reactions, and changing or deleting one\'s own message, in a project\'s room', () => {
  const ANN = { id: 'ann', email: 'ann@example.com' };
  const BO = { id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] };
  const CY = { id: 'cy', email: 'cy@example.com', collaboratesOn: ['p1'] };
  const READER = { id: 'di', email: 'di@example.com', collaboratesOn: [{ project: 'p1', minus: ['message'] as ['message'] }] };
  const OUTSIDER = { id: 'ed', email: 'ed@example.com', collaboratesOn: ['p2'] };
  const thumb = encodeURIComponent('👍');
  const at = (message: string): string => `/api/conversations/channel-p1/messages/${message}`;
  const stored = async (id: string) => (await app.db.engine.getConversation('ann', 'channel-p1'))?.messages.find((message) => message.id === id);
  const seen = async (id: string) => (await app.get<Conversation>('/api/conversations/channel-p1')).data.messages.find((message) => message.id === id) as Record<string, unknown> | undefined;

  beforeEach(async () => {
    for (const person of [ANN, BO, CY]) await app.db.accounts.saveUser({ id: person.id, email: person.email } as never);
    await app.db.projects.saveProjectInfo({ id: 'p1', name: 'Shop', ownerId: 'ann', appType: 'local', createdAt: 'now' } as never);
    await app.db.engine.saveConversation(chat({ id: 'channel-p1', ownerId: 'ann', kind: 'channel', projectId: 'p1', updatedAt: 'then', messages: [
      { id: 'm-ann', role: 'user', author: { kind: 'person', id: 'ann' }, content: 'ship it friday', at: '1' },
      { id: 'm-bo', role: 'user', author: { kind: 'person', id: 'bo' }, content: 'looks good', at: '2', attachments: [{ fileId: 'f1', name: 'x.png' }] },
      { id: 'm-koala', role: 'assistant', author: { kind: 'agent', slug: 'koala' }, content: 'done', at: '3', runId: 'r1' },
      { id: 'm-notice', role: 'notice', author: { kind: 'platform' }, content: 'quiet', at: '4', notice: { key: 'k', kind: 'tree-quiet', text: 'quiet', refs: {}, actions: [] } },
      { role: 'user', author: { kind: 'person', id: 'bo' }, content: 'written before messages had ids', at: '0' },
    ] }));
  });

  it('adds a reaction for anyone who may write in the room, on a person\'s message and on Koala\'s, keeps it, and tells the room', async () => {
    app.setUser(BO);
    expect(await app.put(`${at('m-ann')}/reactions/${thumb}`, {})).toMatchObject({ status: 200, data: { success: true } });
    app.setUser(ANN);
    expect((await app.put(`${at('m-ann')}/reactions/${thumb}`, {})).status).toBe(200);
    expect((await app.put(`${at('m-koala')}/reactions/${encodeURIComponent('🎉')}`, {})).status).toBe(200);
    expect((await stored('m-ann'))?.reactions).toEqual([{ emoji: '👍', by: 'bo' }, { emoji: '👍', by: 'ann' }]);
    expect((await stored('m-koala'))?.reactions).toEqual([{ emoji: '🎉', by: 'ann' }]);
    expect(changed).toEqual(['ann/channel-p1 in p1', 'ann/channel-p1 in p1', 'ann/channel-p1 in p1']);
    expect((await app.db.engine.getConversation('ann', 'channel-p1'))?.updatedAt).toBe('then');
  });

  it('is let through the guard of the owner\'s Koala for someone on the project, who may do nothing else to a conversation there', async () => {
    const koala = await guarded();
    koala.setUser(BO);
    expect((await koala.put(`${at('m-ann')}/reactions/${thumb}`, {})).status).toBe(200);
    expect((await koala.delete(`${at('m-ann')}/reactions/${thumb}`)).status).toBe(200);
    expect((await koala.patch(at('m-bo'), { content: 'looks great' })).status).toBe(200);
    expect((await koala.delete(at('m-bo'))).status).toBe(200);
    expect(await stored('m-bo')).toMatchObject({ content: '' });
    expect((await koala.patch('/api/conversations/channel-p1', { agentSlug: 'other' })).status).toBe(403);
    expect((await koala.delete('/api/conversations/channel-p1')).status).toBe(403);
  });

  it('shows each reader the count, whether they added it and who else did', async () => {
    app.setUser(BO);
    await app.put(`${at('m-ann')}/reactions/${thumb}`, {});
    app.setUser(CY);
    await app.put(`${at('m-ann')}/reactions/${thumb}`, {});
    expect((await seen('m-ann'))?.reactions).toEqual([{ emoji: '👍', count: 2, mine: true, names: ['bo@example.com'] }]);
    app.setUser(ANN);
    expect((await seen('m-ann'))?.reactions).toEqual([{ emoji: '👍', count: 2, mine: false, names: ['bo@example.com', 'cy@example.com'] }]);
  });

  it('adds a reaction once however often it is asked, takes away only the asker\'s own, and tells the room only of a change', async () => {
    app.setUser(BO);
    await app.put(`${at('m-ann')}/reactions/${thumb}`, {});
    expect((await app.put(`${at('m-ann')}/reactions/${thumb}`, {})).status).toBe(200);
    app.setUser(CY);
    expect((await app.delete(`${at('m-ann')}/reactions/${thumb}`)).status).toBe(200);
    expect((await stored('m-ann'))?.reactions).toEqual([{ emoji: '👍', by: 'bo' }]);
    app.setUser(BO);
    expect(await app.delete(`${at('m-ann')}/reactions/${thumb}`)).toMatchObject({ status: 200, data: { success: true } });
    expect((await stored('m-ann'))?.reactions ?? []).toEqual([]);
    expect(changed).toHaveLength(2);
  });

  it('refuses a reaction from someone whose role does not let them write, from someone not on the project, and what is not one emoji', async () => {
    app.setUser(READER);
    expect(await app.put(`${at('m-ann')}/reactions/${thumb}`, {})).toMatchObject({ status: 403, data: { error: 'Your role on this project does not let you write in it.' } });
    expect((await app.delete(`${at('m-ann')}/reactions/${thumb}`)).status).toBe(403);
    app.setUser(OUTSIDER);
    expect(await app.put(`${at('m-ann')}/reactions/${thumb}`, {})).toMatchObject({ status: 404, data: { error: 'No such conversation' } });
    app.setUser(BO);
    expect(await app.put(`${at('m-ann')}/reactions/thumbsup`, {})).toMatchObject({ status: 400, data: { error: 'A reaction is one emoji.' } });
    expect(await app.put(`${at('m-notice')}/reactions/${thumb}`, {})).toMatchObject({ status: 409, data: { error: 'A notice takes no reactions.' } });
    expect(await app.put(`${at('nope')}/reactions/${thumb}`, {})).toMatchObject({ status: 404, data: { error: 'No such message' } });
    expect(await app.put(`${at('undefined')}/reactions/${thumb}`, {})).toMatchObject({ status: 404, data: { error: 'No such message' } });
    expect((await app.db.engine.getConversation('ann', 'channel-p1'))?.messages.some((message) => message.reactions?.length)).toBe(false);
    expect(changed).toEqual([]);
  });

  it('changes the words of the asker\'s own message, shows it as edited, and tells the room', async () => {
    app.setUser(BO);
    expect(await app.patch(at('m-bo'), { content: ' looks great ' })).toMatchObject({ status: 200, data: { success: true } });
    const kept = await stored('m-bo');
    expect(kept).toMatchObject({ content: 'looks great', author: { kind: 'person', id: 'bo' }, at: '2', attachments: [{ fileId: 'f1', name: 'x.png' }] });
    expect(kept?.editedAt).toMatch(/^\d{4}-/);
    app.setUser(ANN);
    expect(await seen('m-bo')).toMatchObject({ content: 'looks great', editedAt: kept?.editedAt, authorName: 'bo@example.com' });
    expect(changed).toEqual(['ann/channel-p1 in p1']);
  });

  it('refuses to change or delete another person\'s message, the owner included, and Koala\'s words and notices', async () => {
    const notTheirs = { status: 403, data: { error: 'Only the person who wrote a message may change or delete it.' } };
    app.setUser(ANN);
    expect(await app.patch(at('m-bo'), { content: 'no' })).toMatchObject(notTheirs);
    expect(await app.delete(at('m-bo'))).toMatchObject(notTheirs);
    expect(await app.patch(at('m-koala'), { content: 'no' })).toMatchObject(notTheirs);
    expect(await app.delete(at('m-notice'))).toMatchObject(notTheirs);
    app.setUser(CY);
    expect(await app.patch(at('m-bo'), { content: 'no' })).toMatchObject(notTheirs);
    expect(await app.delete(at('m-ann'))).toMatchObject(notTheirs);
    expect((await app.db.engine.getConversation('ann', 'channel-p1'))?.messages.map((message) => message.content)).toEqual(['ship it friday', 'looks good', 'done', 'quiet', 'written before messages had ids']);
    expect(changed).toEqual([]);
  });

  it('refuses a change by someone whose role no longer lets them write, by someone not on the project, to no words, and to a message that is not there', async () => {
    app.setUser({ ...BO, collaboratesOn: [{ project: 'p1', minus: ['message'] }] });
    expect(await app.patch(at('m-bo'), { content: 'x' })).toMatchObject({ status: 403, data: { error: 'Your role on this project does not let you write in it.' } });
    expect((await app.delete(at('m-bo'))).status).toBe(403);
    app.setUser(OUTSIDER);
    expect((await app.patch(at('m-bo'), { content: 'x' })).status).toBe(404);
    expect((await app.delete(at('m-bo'))).status).toBe(404);
    app.setUser(ANN);
    expect(await app.patch(at('m-ann'), { content: '  ' })).toMatchObject({ status: 400, data: { error: 'the message is empty' } });
    expect(await app.patch(at('m-ann'), {})).toMatchObject({ status: 400, data: { error: 'the message is empty' } });
    expect(await app.patch(at('nope'), { content: 'x' })).toMatchObject({ status: 404, data: { error: 'No such message' } });
    expect(await app.delete(at('nope'))).toMatchObject({ status: 404, data: { error: 'No such message' } });
    expect(changed).toEqual([]);
  });

  it('deletes the asker\'s own message, leaving a line with no words, files or reactions, and nothing more can be done to it', async () => {
    app.setUser(ANN);
    await app.put(`${at('m-bo')}/reactions/${thumb}`, {});
    app.setUser(BO);
    expect(await app.delete(at('m-bo'))).toMatchObject({ status: 200, data: { success: true } });
    const kept = await stored('m-bo');
    expect(kept).toMatchObject({ id: 'm-bo', role: 'user', author: { kind: 'person', id: 'bo' }, content: '', at: '2' });
    expect(kept?.deletedAt).toMatch(/^\d{4}-/);
    expect(kept).not.toHaveProperty('attachments');
    expect(kept?.reactions ?? []).toEqual([]);
    app.setUser(ANN);
    expect(await seen('m-bo')).toMatchObject({ content: '', deletedAt: kept?.deletedAt, authorName: 'bo@example.com' });
    const gone = { status: 409, data: { error: 'That message was deleted.' } };
    expect(await app.put(`${at('m-bo')}/reactions/${thumb}`, {})).toMatchObject(gone);
    app.setUser(BO);
    expect(await app.patch(at('m-bo'), { content: 'back' })).toMatchObject(gone);
    expect(await app.delete(at('m-bo'))).toMatchObject(gone);
    expect(changed).toHaveLength(2);
  });

  it('does the same in a person\'s own chat with Koala, telling only them', async () => {
    await app.db.engine.saveConversation(chat({ id: 'own', ownerId: 'ann', messages: [
      { id: 'q', role: 'user', author: { kind: 'person', id: 'ann' }, content: 'whats left', at: '1', runId: 'r1' },
      { id: 'a', role: 'assistant', author: { kind: 'agent', slug: 'koala' }, content: 'two stories', at: '2', runId: 'r1' },
    ] }));
    app.setUser(ANN);
    expect((await app.patch('/api/conversations/own/messages/q', { content: 'what is left' })).status).toBe(200);
    expect((await app.put(`/api/conversations/own/messages/a/reactions/${thumb}`, {})).status).toBe(200);
    expect((await app.db.engine.getConversation('ann', 'own'))?.messages).toMatchObject([{ content: 'what is left' }, { reactions: [{ emoji: '👍', by: 'ann' }] }]);
    expect(changed).toEqual(['ann/own', 'ann/own']);
    app.setUser(BO);
    expect((await app.put(`/api/conversations/own/messages/a/reactions/${thumb}`, {})).status).toBe(404);
  });
});
