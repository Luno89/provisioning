import { describe, expect, it } from 'vitest';
import { roomsOf, type RoomsSource } from './project-rooms.js';

const at = 't';
const tree = (id: string, projectIds: string[], ownerId = 'ann') => ({ id, ownerId, projectIds });
const chat = (id: string, over: Partial<RoomsSource['conversations'][number]> = {}) => ({ id, ownerId: 'ann', title: `chat ${id}`, messages: [], updatedAt: at, ...over });

const source = (over: Partial<RoomsSource> = {}): RoomsSource => ({
  project: { id: 'p1', ownerId: 'ann' },
  general: { id: 'channel-p1', title: 'Shop' },
  owner: true,
  trees: [tree('shop', ['p1']), tree('blog', ['p2']), tree('theirs', ['p1'], 'bo')],
  conversations: [],
  ...over,
});

describe('the rooms of a project', () => {
  it('has the room for everyone, and no other chat until one is started', () => {
    expect(roomsOf(source())).toEqual({ general: { id: 'channel-p1', title: 'Shop' }, chats: [] });
  });

  it('lists the owner the other chats about the project or its plans, newest first, and never the channel, a story\'s chat or another project\'s', () => {
    const conversations = [
      chat('channel-p1', { kind: 'channel', projectId: 'p1' }),
      chat('old', { projectId: 'p1', updatedAt: '2026-01-01', messages: [{ role: 'user', content: 'hi', at }] }),
      chat('new', { treeId: 'shop', updatedAt: '2026-02-01' }),
      chat('story-first', { kind: 'item', projectId: 'p1', treeId: 'shop' }),
      chat('elsewhere', { projectId: 'p2' }),
      chat('others-plan', { treeId: 'theirs' }),
      chat('theirs', { projectId: 'p1', ownerId: 'bo' }),
    ];
    expect(roomsOf(source({ conversations })).chats).toEqual([
      { id: 'new', title: 'chat new', updatedAt: '2026-02-01', messageCount: 0 },
      { id: 'old', title: 'chat old', updatedAt: '2026-01-01', messageCount: 1 },
    ]);
  });

  it('lists someone on the project only the chats that carry the project, which are the ones they can open', () => {
    const conversations = [chat('carried', { projectId: 'p1', treeId: 'shop' }), chat('plan-only', { treeId: 'shop' })];
    expect(roomsOf(source({ owner: false, conversations })).chats.map((room) => room.id)).toEqual(['carried']);
  });
});
