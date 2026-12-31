import { describe, it, expect, afterEach } from 'vitest';
import axios from 'axios';
import { Router } from 'express';
import { mountRouter, TEST_USER, type Harness } from '../../platform/routes/test-harness.js';
import { projectRoomsRouter } from './project-rooms.js';
import { projectReachIn } from '../lib/project-reach.js';
import { conversationsRouter } from '../../engine/routes/conversations.js';
import { ProjectChannelService } from '../services/ProjectChannelService.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

describe('a project\'s rooms over HTTP', () => {
  it('makes the room for everyone when first opened, lists the other chats and never a story\'s room among them, and takes plain messages without a turn only in the room for everyone', async () => {
    const posted: string[] = [];
    h = await mountRouter({
      prefix: '/api',
      router: (db) => {
        const channels = new ProjectChannelService({
          conversation: (ownerId, id) => db.engine.getConversation(ownerId, id),
          save: (conversation) => db.engine.saveConversation(conversation),
          bind: (ownerId, id, binding) => db.engine.bindConversation(ownerId, id, binding),
          trees: () => db.projects.getTrees(),
          saveProjectInfo: (entry) => db.projects.saveProjectInfo(entry),
        });
        const mine = async (ownerId: string) => (await db.engine.getConversations()).filter((conversation) => conversation.ownerId === ownerId);
        const all = Router();
        all.use(projectRoomsRouter({ channels, db, projectReach: projectReachIn(db.projects) }));
        all.use(conversationsRouter({ db, ownedConversations: mine, ownedTrees: async (ownerId) => (await db.projects.getTrees()).filter((tree) => tree.ownerId === ownerId), posted: (ownerId, id) => { posted.push(`${ownerId} ${id}`); } }));
        return all;
      },
    });
    await h.db.projects.saveProject({ id: 'p1', name: 'Shop', ownerId: TEST_USER.id, appType: 'gitapp', roles: [], createdAt: 't' });
    await h.db.projects.saveTree({ id: 't1', ownerId: TEST_USER.id, name: 'Shop', type: 'odoo-addons', projectIds: ['p1'], createdAt: 't', updatedAt: 't' });
    await h.db.projects.saveBranch({ id: 'b1', ownerId: TEST_USER.id, treeId: 't1', title: 'Invoices', createdAt: 't', updatedAt: 't' });
    await h.db.projects.saveLeaf({ id: 'l1', ownerId: TEST_USER.id, branchId: 'b1', title: 'Footer', status: 'pending', createdAt: 't', updatedAt: 't' });
    await h.db.engine.saveConversation({ id: 'side', ownerId: TEST_USER.id, title: 'About the discount', projectId: 'p1', messages: [], createdAt: 't', updatedAt: 't' });

    const opened = (await axios.get<unknown>(h.url('/api/p1/rooms'))).data;
    expect(opened).toEqual({
      general: { id: 'channel-p1', title: 'Shop' },
      chats: [{ id: 'side', title: 'About the discount', updatedAt: 't', messageCount: 0 }],
    });

    await h.db.engine.saveConversation({ id: 'story-l1', ownerId: TEST_USER.id, title: 'Footer', kind: 'item', projectId: 'p1', treeId: 't1', leafId: 'l1', messages: [], createdAt: 't', updatedAt: 't' });
    const started = (await axios.post<{ id: string; projectId?: string }>(h.url('/api'), { title: 'Pricing ideas', treeId: 't1' })).data;
    expect(started.projectId).toBe('p1');
    const after = (await axios.get<{ chats: { id: string }[] }>(h.url('/api/p1/rooms'))).data;
    expect(after.chats.map((chat) => chat.id).sort()).toEqual([started.id, 'side'].sort());

    const said = await axios.post<{ message?: unknown }>(h.url('/api/channel-p1/messages'), { content: '  the shop opens at 9  ' }, { validateStatus: () => true });
    expect(said.status).toBe(201);
    expect(said.data.message).toMatchObject({ role: 'user', author: { kind: 'person', id: TEST_USER.id }, content: 'the shop opens at 9' });
    expect(posted).toEqual([`${TEST_USER.id} channel-p1`]);
    expect((await axios.post(h.url('/api/channel-p1/messages'), { content: ' ' }, { validateStatus: () => true })).status).toBe(400);
    expect((await axios.post(h.url('/api/side/messages'), { content: 'hi' }, { validateStatus: () => true })).status).toBe(409);
    expect((await axios.post(h.url('/api/story-l1/messages'), { content: 'hi' }, { validateStatus: () => true })).status).toBe(409);
    expect((await axios.get(h.url('/api/p9/rooms'), { validateStatus: () => true })).status).toBe(404);
  });
});
