import { describe, it, expect } from 'vitest';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { ConversationNoticeService } from './ConversationNoticeService.js';
import { notice, noticeServiceSuite } from '../testing/notice-service-suite.js';

noticeServiceSuite(async () => memoryDatabase());

type NoticeDeps = ConstructorParameters<typeof ConversationNoticeService>[0];

const noticesIn = (db: ReturnType<typeof memoryDatabase>, over: Pick<NoticeDeps, 'told'> & Partial<NoticeDeps>) => new ConversationNoticeService({
  conversations: () => db.engine.getConversations(),
  append: (ownerId, id, message) => db.engine.appendNotice(ownerId, id, message),
  ...over,
});

describe('a notice in a project\'s channel', () => {
  it('is told together with its project, so the people on the project hear it; other chats are told as the owner\'s alone', async () => {
    const db = memoryDatabase();
    await db.engine.saveConversation({ id: 'channel-p1', ownerId: 'bo', title: 'c', messages: [], createdAt: 't', updatedAt: 't', projectId: 'p1' } as never);
    await db.engine.saveConversation({ id: 'about-t1', ownerId: 'bo', title: 't', messages: [], createdAt: 't', updatedAt: 't', treeId: 't1' } as never);
    const told: string[] = [];
    const service = noticesIn(db, {
      told: (ownerId, id, projectId) => { told.push(`${ownerId} ${id} ${projectId ?? 'owner alone'}`); },
      channelOf: async (_ownerId, projectId) => (projectId === 'p1' ? 'channel-p1' : undefined),
    });
    await service.post('bo', { projectId: 'p1' }, notice);
    await service.post('bo', { treeId: 't1' }, { ...notice, key: 'tree-only' });
    expect(told).toEqual(['bo channel-p1 p1', 'bo about-t1 owner alone']);
  });
});
