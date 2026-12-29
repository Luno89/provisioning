import { Router } from 'express';
import { describe, expect, it } from 'vitest';
import { matches, mock } from 'vitest-mock-extended';
import type { ChatItem, Conversation } from '../../engine/index.js';
import { COLLABORATOR_ROLE } from '../../platform/lib/permissions.js';
import { projectsOnly } from '../../platform/middleware/projects-only.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { TEST_USER, type HarnessUser } from '../../platform/routes/test-harness.js';
import { routesInProcess, type RouteAnswer } from '../../platform/testing/routes.js';
import { COLLABORATOR_REACHES } from '../lib/collaborator-reaches.js';
import type { ItemChatService } from '../services/ItemChatService.js';
import { collaboratorOn } from '../testing/collaborator.js';
import { itemChatsRouter } from './item-chats.js';

const chat = (id: string, title: string, ownerId = TEST_USER.id): Conversation => ({ id, ownerId, title, kind: 'item', messages: [], createdAt: 't', updatedAt: 't' });

const plain = ({ status, data }: RouteAnswer) => ({ status, body: data });

async function setUp() {
  const items = mock<ItemChatService>();
  const db = memoryDatabase();
  const routes = await routesInProcess({ prefix: '/', db, router: () => itemChatsRouter({ items, db: db.projects }) });
  return { items, routes };
}

async function annsKoala(user: HarnessUser) {
  const items = mock<ItemChatService>();
  const db = memoryDatabase();
  for (const id of ['p1', 'p2']) await db.projects.saveProject({ id, name: id, ownerId: 'ann', appType: 'gitapp', roles: [COLLABORATOR_ROLE], createdAt: 't' });
  await db.projects.saveTree({ id: 'shop', ownerId: 'ann', name: 'shop', type: 'api-service', projectIds: ['p1'], createdAt: 't', updatedAt: 't' });
  await db.projects.saveTree({ id: 'blog', ownerId: 'ann', name: 'blog', type: 'api-service', projectIds: ['p2'], createdAt: 't', updatedAt: 't' });
  await db.projects.saveTree({ id: 'notes', ownerId: 'ann', name: 'notes', type: 'research', createdAt: 't', updatedAt: 't' });
  await db.projects.saveBranch({ id: 'checkout', ownerId: 'ann', treeId: 'shop', title: 'checkout', createdAt: 't', updatedAt: 't' });
  await db.projects.saveBranch({ id: 'posts', ownerId: 'ann', treeId: 'blog', title: 'posts', createdAt: 't', updatedAt: 't' });
  await db.projects.saveBranch({ id: 'method', ownerId: 'ann', treeId: 'notes', title: 'method', createdAt: 't', updatedAt: 't' });
  await db.projects.saveLeaf({ id: 'pay', ownerId: 'ann', branchId: 'checkout', title: 'pay', status: 'pending', createdAt: 't', updatedAt: 't' });
  await db.projects.saveLeaf({ id: 'write', ownerId: 'ann', branchId: 'posts', title: 'write', status: 'pending', createdAt: 't', updatedAt: 't' });
  await db.projects.saveLeaf({ id: 'sample', ownerId: 'ann', branchId: 'method', title: 'sample', status: 'pending', createdAt: 't', updatedAt: 't' });
  const routes = await routesInProcess({
    prefix: '/api', db, user, claims: { role: 'instance', instanceOwnerId: 'ann' },
    router: () => Router().use(projectsOnly(COLLABORATOR_REACHES, 'ann')).use('/items', itemChatsRouter({ items, db: db.projects })),
  });
  return { items, routes };
}

describe('opening the chat of a story or a feature', () => {
  it('asks for a story\'s chat by its leaf and answers the chat\'s id and title', async () => {
    const { items, routes } = await setUp();
    items.ensure.calledWith(TEST_USER.id, matches<ChatItem>((item) => item.kind === 'story' && item.leafId === 'l1')).mockResolvedValue(chat('story-l1', 'Checkout'));
    expect(plain(await routes.post('/story/l1/chat'))).toEqual({ status: 200, body: { id: 'story-l1', title: 'Checkout' } });
  });

  it('asks for a feature\'s chat by its branch', async () => {
    const { items, routes } = await setUp();
    items.ensure.calledWith(TEST_USER.id, matches<ChatItem>((item) => item.kind === 'feature' && item.branchId === 'b1')).mockResolvedValue(chat('feature-b1', 'Payments'));
    expect(plain(await routes.post('/feature/b1/chat'))).toEqual({ status: 200, body: { id: 'feature-b1', title: 'Payments' } });
  });

  it('refuses any other kind of item without asking the service', async () => {
    const { items, routes } = await setUp();
    expect(plain(await routes.post('/epic/t1/chat'))).toEqual({ status: 404, body: { error: 'Only a story or a feature has its own chat' } });
    expect(items.ensure).not.toHaveBeenCalled();
  });

  it('answers 404 naming the kind when the person has no such item', async () => {
    const { items, routes } = await setUp();
    items.ensure.mockResolvedValue(undefined);
    expect(plain(await routes.post('/story/nope/chat'))).toEqual({ status: 404, body: { error: 'No such story' } });
    expect(plain(await routes.post('/feature/nope/chat'))).toEqual({ status: 404, body: { error: 'No such feature' } });
  });
});

describe('the rooms of a project\'s stories and features, for someone the owner put on it', () => {
  it('opens the room of a story and of a feature on their project, as the owner\'s own chat', async () => {
    const { items, routes } = await annsKoala(collaboratorOn('p1'));
    items.ensure.calledWith('ann', matches<ChatItem>((item) => item.kind === 'story' && item.leafId === 'pay')).mockResolvedValue(chat('story-pay', 'pay', 'ann'));
    items.ensure.calledWith('ann', matches<ChatItem>((item) => item.kind === 'feature' && item.branchId === 'checkout')).mockResolvedValue(chat('feature-checkout', 'checkout', 'ann'));
    expect(plain(await routes.post('/api/items/story/pay/chat'))).toEqual({ status: 200, body: { id: 'story-pay', title: 'pay' } });
    expect(plain(await routes.post('/api/items/feature/checkout/chat'))).toEqual({ status: 200, body: { id: 'feature-checkout', title: 'checkout' } });
  });

  it('hides a story of another of the owner\'s projects, and of a plan that has no project, without making its chat', async () => {
    const { items, routes } = await annsKoala(collaboratorOn('p1'));
    expect(plain(await routes.post('/api/items/story/write/chat'))).toEqual({ status: 404, body: { error: 'No such story' } });
    expect(plain(await routes.post('/api/items/feature/posts/chat'))).toEqual({ status: 404, body: { error: 'No such feature' } });
    expect(plain(await routes.post('/api/items/story/sample/chat'))).toEqual({ status: 404, body: { error: 'No such story' } });
    expect(items.ensure).not.toHaveBeenCalled();
  });
});
