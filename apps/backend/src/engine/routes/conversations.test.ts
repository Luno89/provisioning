import { beforeEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { AttachableFile } from '../lib/attachments.js';
import type { Conversation } from '../lib/conversations.js';
import { TEST_USER } from '../../platform/routes/test-harness.js';
import { routesInProcess, type InProcessRoutes } from '../../platform/testing/routes.js';
import { conversationsRouter, type ConversationsRouterDeps } from './conversations.js';

type Workspaces = NonNullable<ConversationsRouterDeps['workspaces']>;
type Turns = NonNullable<ConversationsRouterDeps['turns']>;

const chat = (over: Partial<Conversation> = {}): Conversation => ({ id: 'c1', ownerId: TEST_USER.id, title: 'Chat', messages: [], createdAt: 'a', updatedAt: 'a', ...over });

let app: InProcessRoutes;
let workspaces: ReturnType<typeof mock<Required<Workspaces>>>;
let turns: ReturnType<typeof mock<Turns>>;
let posted: string[];
let binding: Record<string, string> | undefined;
let attachable: Record<string, AttachableFile> = {};

const mount = (drop: readonly (keyof ConversationsRouterDeps)[] = []) => routesInProcess({
  prefix: '/api/conversations',
  router: (db) => {
    const deps: ConversationsRouterDeps = {
    db,
    ownedConversations: async (userId) => (await db.engine.getConversations()).filter((one) => one.ownerId === userId),
    ownedTrees: async (userId) => (await db.projects.getTrees()).filter((tree) => tree.ownerId === userId),
    ownedProjects: async (userId) => (await db.projects.getProjects()).filter((project) => project.ownerId === userId),
    workspaces,
    turns,
    posted: (ownerId, conversationId, projectId) => { posted.push(`${ownerId}/${conversationId}${projectId ? ` in ${projectId}` : ''}`); },
    binding: async () => binding,
    attachable: async (ownerId, fileId) => attachable[`${ownerId}:${fileId}`],
    };
    for (const key of drop) Reflect.deleteProperty(deps, key);
    return conversationsRouter(deps);
  },
});

beforeEach(async () => {
  workspaces = mock<Required<Workspaces>>();
  turns = mock<Turns>();
  turns.settle.mockImplementation(async (conversation) => conversation);
  posted = [];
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
    await app.db.accounts.saveUserTakingEmail({ id: 'cy', email: 'bo@example.com' } as never);
    expect(await shown()).toEqual([['first', undefined], ['second', 'Someone'], ['third', 'Someone']]);
  });
});
