import { describe, expect, it } from 'vitest';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import { conversationBinding } from './conversation-binding.js';

describe('what a run is told of who is asking in a project\'s channel', () => {
  it('names them by their email, and as someone once another person has that email', async () => {
    const db = memoryDatabase();
    await db.accounts.saveUser({ id: 'ann', email: 'ann@example.com' } as never);
    await db.projects.saveProjectInfo({ id: 'p1', name: 'shop', ownerId: 'ann' } as never);
    await db.engine.saveConversation({ id: 'channel-p1', ownerId: 'ann', kind: 'channel', projectId: 'p1', title: 'shop', messages: [], createdAt: 't', updatedAt: 't' } as never);
    const chat = async (): Promise<string | undefined> => (await conversationBinding(db)('ann', 'channel-p1'))?.chat;
    expect(await chat()).toContain(' ann@example.com is asking you now.');
    await db.accounts.saveUserTakingEmail({ id: 'bo', email: 'ann@example.com' } as never);
    expect(await chat()).toContain(' Someone is asking you now.');
  });
});
