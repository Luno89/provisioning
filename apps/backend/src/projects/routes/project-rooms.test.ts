import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { Conversation } from '../../engine/index.js';
import { COLLABORATOR_ROLE, type ProjectMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { TEST_USER, type HarnessUser } from '../../platform/routes/test-harness.js';
import { projectReachIn } from '../lib/project-reach.js';
import { routesInProcess, type RouteAnswer } from '../../platform/testing/routes.js';
import type { ProjectChannelService } from '../services/ProjectChannelService.js';
import { projectRoomsRouter } from './project-rooms.js';

const project: ProjectMetadata = { id: 'p1', name: 'Shop', ownerId: TEST_USER.id, appType: 'gitapp', roles: [COLLABORATOR_ROLE], createdAt: 't' };
const conversation = (over: Partial<Conversation>): Conversation => ({ id: 'c', ownerId: TEST_USER.id, title: 'chat', messages: [], createdAt: 't', updatedAt: 't', ...over });

const plain = ({ status, data }: RouteAnswer) => ({ status, body: data });

async function setUp(conversations: Conversation[], user: HarnessUser = TEST_USER, held: ProjectMetadata = project) {
  const channels = mock<ProjectChannelService>();
  channels.ensure.mockResolvedValue(conversation({ id: 'channel-p1', ownerId: held.ownerId!, title: 'Shop', kind: 'channel', projectId: 'p1', treeId: 't1' }));
  const db = memoryDatabase();
  await db.projects.saveProject(held);
  await db.projects.saveTree({ id: 't1', ownerId: held.ownerId!, name: 'Shop', type: 'odoo-addons', projectIds: ['p1'], createdAt: 't', updatedAt: 't' });
  await db.projects.saveBranch({ id: 'b1', ownerId: held.ownerId!, treeId: 't1', title: 'Invoices', createdAt: 't', updatedAt: 't' });
  await db.projects.saveLeaf({ id: 'l1', ownerId: held.ownerId!, branchId: 'b1', title: 'Footer', status: 'running', createdAt: 't', updatedAt: 't' });
  for (const held of conversations) await db.engine.saveConversation(held);
  const router = projectRoomsRouter({ channels, db, projectReach: projectReachIn(db.projects) });
  const routes = await routesInProcess({ prefix: '/', db, router: () => router, user });
  return { channels, routes, db };
}

const BO: HarnessUser = { id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] };
const anns = (roles: ProjectMetadata['roles']): ProjectMetadata => ({ ...project, ownerId: 'ann', roles });

describe('starting a chat in a project', () => {
  it('makes a room the project carries, kept with its owner, for the owner and for someone whose role may ask Koala', async () => {
    const owners = await setUp([]);
    const made = await owners.routes.post('/p1/rooms', { title: '  Pricing ideas ' });
    expect(made).toMatchObject({ status: 201, data: { title: 'Pricing ideas' } });
    const theirs = await setUp([], BO, anns([COLLABORATOR_ROLE]));
    const started = await theirs.routes.post('/p1/rooms', {});
    expect(started).toMatchObject({ status: 201, data: { title: 'New chat' } });
    const id = (started.data as { id: string }).id;
    expect(await theirs.db.engine.getConversation('ann', id)).toMatchObject({ id, ownerId: 'ann', projectId: 'p1', title: 'New chat', messages: [] });
    expect(((await theirs.routes.get('/p1/rooms')).data as { chats: { id: string }[] }).chats.map((chat) => chat.id)).toEqual([id]);
  });

  it('refuses someone whose role may not ask Koala, told why, and someone who is not on the project, and makes nothing', async () => {
    const reader = await setUp([], BO, anns([{ id: 'reader', name: 'Reader', actions: ['message'], default: true }]));
    expect(plain(await reader.routes.post('/p1/rooms', {}))).toEqual({ status: 403, body: { error: 'Your role on this project does not let you ask Koala in it.' } });
    const elsewhere = await setUp([], { id: 'cy', email: 'cy@example.com', collaboratesOn: ['p2'] }, anns([COLLABORATOR_ROLE]));
    expect(plain(await elsewhere.routes.post('/p1/rooms', {}))).toEqual({ status: 404, body: { error: 'Project not found' } });
    expect([await reader.db.engine.getConversations(), await elsewhere.db.engine.getConversations()]).toEqual([[], []]);
  });
});

describe('a project\'s rooms', () => {
  it('answers the room for everyone and the other chats about the project or its plan, newest first', async () => {
    const { routes } = await setUp([
      conversation({ id: 'channel-p1', kind: 'channel', projectId: 'p1' }),
      conversation({ id: 'old', title: 'Older', projectId: 'p1', updatedAt: '2026-01-01', messages: [{ role: 'user', content: 'hi', at: 't' }] }),
      conversation({ id: 'new', title: 'Newer', treeId: 't1', updatedAt: '2026-02-01' }),
      conversation({ id: 'story-l1', kind: 'item', projectId: 'p1' }),
      conversation({ id: 'elsewhere', projectId: 'p2' }),
    ]);
    expect(plain(await routes.get('/p1/rooms'))).toEqual({
      status: 200,
      body: {
        general: { id: 'channel-p1', title: 'Shop' },
        chats: [
          { id: 'new', title: 'Newer', updatedAt: '2026-02-01', messageCount: 0 },
          { id: 'old', title: 'Older', updatedAt: '2026-01-01', messageCount: 1 },
        ],
      },
    });
  });

  it('answers 404 for a project the caller cannot see, without making its room for everyone', async () => {
    const { channels, routes } = await setUp([]);
    expect(plain(await routes.get('/p9/rooms'))).toEqual({ status: 404, body: { error: 'Project not found' } });
    expect(channels.ensure).not.toHaveBeenCalled();
  });

  it('opens for someone the owner put on the project with the chats they can open, and stays hidden from someone on another', async () => {
    const theirs = { ...project, ownerId: 'ann' };
    const chats = [conversation({ id: 'carried', title: 'Carried', projectId: 'p1', ownerId: 'ann' }), conversation({ id: 'plan-only', title: 'Plan only', treeId: 't1', ownerId: 'ann' })];
    const onIt = await setUp(chats, { id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] }, theirs);
    expect(plain(await onIt.routes.get('/p1/rooms'))).toMatchObject({ status: 200, body: { general: { id: 'channel-p1' }, chats: [{ id: 'carried' }] } });
    expect(((await onIt.routes.get('/p1/rooms')).data as { chats: unknown[] }).chats).toHaveLength(1);
    const elsewhere = await setUp(chats, { id: 'cy', email: 'cy@example.com', collaboratesOn: ['p2'] }, theirs);
    expect(plain(await elsewhere.routes.get('/p1/rooms'))).toEqual({ status: 404, body: { error: 'Project not found' } });
    expect(elsewhere.channels.ensure).not.toHaveBeenCalled();
  });

  it('answers 409 when the project has no owner and so no rooms', async () => {
    const { channels, routes } = await setUp([]);
    channels.ensure.mockResolvedValue(undefined);
    expect(plain(await routes.get('/p1/rooms'))).toEqual({ status: 409, body: { error: 'The project has no owner, so it has no rooms' } });
  });
});
