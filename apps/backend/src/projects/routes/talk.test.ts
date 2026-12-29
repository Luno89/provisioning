import { Router } from 'express';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Conversation, ConversationMessage } from '../../engine/index.js';
import { asPerson, COLLABORATOR_ROLE } from '../../platform/index.js';
import { projectsOnly } from '../../platform/middleware/projects-only.js';
import type { HarnessUser } from '../../platform/routes/test-harness.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { routesInProcess, type InProcessRoutes } from '../../platform/testing/routes.js';
import { COLLABORATOR_REACHES } from '../lib/collaborator-reaches.js';
import type { Talk } from '../lib/talk.js';
import { TalkService } from '../services/TalkService.js';
import { talkRouter } from './talk.js';

const ANN: HarnessUser = { id: 'ann', email: 'ann@example.com' };
const BO: HarnessUser = { id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] };

const at = (minute: number): string => `2026-12-28T10:${String(minute).padStart(2, '0')}:00.000Z`;
const by = (author: string, content: string, minute: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({ id: `${author}-${minute}`, role: 'user', author: { kind: 'person', id: author }, content, at: at(minute), ...over });
const koala = (content: string, minute: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({ id: `koala-${minute}`, role: 'assistant', content, at: at(minute), ...over });
const live = (minute: number): ConversationMessage => ({ id: `live-${minute}`, role: 'notice', author: { kind: 'platform' }, content: 'Shop is live', at: at(minute), notice: { key: `k${minute}`, kind: 'release-live', text: 'Shop is live', refs: {}, actions: [] } });

let db: ReturnType<typeof memoryDatabase>;
let app: InProcessRoutes;

const room = (id: string, messages: ConversationMessage[], over: Partial<Conversation> = {}) =>
  db.engine.saveConversation({ id, ownerId: 'ann', title: id, projectId: 'p1', messages, createdAt: at(0), updatedAt: at(0), ...over });
const read = (personId: string, conversationId: string, through: number, minute: number) => db.engine.markRoomRead({ personId, conversationId, through, at: at(minute) });
const talkOf = async (user: HarnessUser): Promise<Talk> => {
  app.setUser(user);
  const answered = await app.get<Talk>('/api/talk');
  expect(answered.status).toBe(200);
  return answered.data;
};

beforeEach(async () => {
  db = memoryDatabase();
  for (const id of ['p1', 'p2']) await db.projects.saveProject({ id, name: id === 'p1' ? 'Shop' : 'Garden', ownerId: 'ann', appType: 'gitapp', roles: [COLLABORATOR_ROLE], createdAt: 't' });
  await db.projects.saveTree({ id: 't1', ownerId: 'ann', name: 'Shop', type: 'odoo-addons', projectIds: ['p1'], createdAt: 't', updatedAt: 't' });
  for (const { id, email } of [ANN, BO]) await db.accounts.saveUser({ id, email, emailVerified: true, twoFactorEnabled: false, createdAt: 't' } as never);
  app = await routesInProcess({
    prefix: '/api',
    db,
    user: ANN,
    router: () => Router().use(projectsOnly(COLLABORATOR_REACHES, 'ann')).use('/talk', talkRouter({ talk: new TalkService({ db }) })),
  });
});

describe('what a person has not read, by project and room', () => {
  it('counts what others said past how far they have read in each room, and the project\'s rooms together', async () => {
    await room('channel-p1', [by('ann', 'one', 1), by('bo', 'two', 2), by('bo', 'three', 3)], { kind: 'channel', title: 'Shop' });
    await room('story-l1', [by('ann', 'why', 1), koala('because', 4)], { kind: 'item', leafId: 'l1', title: 'Pay by card' });
    await room('chat-9', [by('ann', 'ideas', 1)], { title: 'Pricing ideas' });
    await room('of-the-plan', [koala('done', 2)], { projectId: undefined, treeId: 't1', title: 'Of the plan' });
    await room('private', [koala('secret', 5)], { projectId: undefined });
    await read('ann', 'channel-p1', 2, 5);
    const { projects } = await talkOf(ANN);
    expect(projects.map(({ id, name, unread }) => [id, name, unread])).toEqual([['p1', 'Shop', 3], ['p2', 'Garden', 0]]);
    expect(projects[0]!.rooms.map(({ conversationId, room: place, title, unread }) => [conversationId, place, title, unread])).toEqual([
      ['channel-p1', 'general', '# general', 1],
      ['story-l1', 'story-l1', 'Pay by card', 1],
      ['chat-9', 'chat-9', 'Pricing ideas', 0],
      ['of-the-plan', 'of-the-plan', 'Of the plan', 1],
    ]);
  });

  it('says the last thing said in each room and in the project, by whom and when, in one line', async () => {
    await room('channel-p1', [by('ann', 'ship it', 1), by('bo', `first\n\n  line ${'x'.repeat(300)}`, 6)], { kind: 'channel' });
    await room('chat-9', [by('ann', 'mine', 2)]);
    await room('story-l1', [koala('built it', 3)], { kind: 'item' });
    await room('story-l2', [by('bo', '', 4, { attachments: [{ fileId: 'f', name: 'party.gif' }] })], { kind: 'item' });
    await room('story-l3', [live(5)], { kind: 'item' });
    const shop = (await talkOf(ANN)).projects[0]!;
    const last = Object.fromEntries(shop.rooms.map((one) => [one.room, one.last]));
    expect(last.general).toMatchObject({ by: 'bo@example.com', at: at(6) });
    expect(last.general!.said).toHaveLength(140);
    expect(last.general!.said.startsWith('first line xxx')).toBe(true);
    expect(last).toMatchObject({
      'chat-9': { by: 'You', said: 'mine', at: at(2) },
      'story-l1': { by: 'Koala', said: 'built it', at: at(3) },
      'story-l2': { by: 'bo@example.com', said: 'party.gif', at: at(4) },
      'story-l3': { said: 'Shop is live', at: at(5) },
    });
    expect(last['story-l3']).not.toHaveProperty('by');
    expect(shop.last).toEqual({ ...last.general, room: 'general' });
  });

  it('says how many of the unread messages name the person', async () => {
    await room('channel-p1', [by('bo', '@ann can you look', 1), by('bo', 'and this', 2)], { kind: 'channel' });
    const shop = (await talkOf(ANN)).projects[0]!;
    expect([shop.named, shop.rooms[0]!.named]).toEqual([1, 1]);
    await read('ann', 'channel-p1', 2, 3);
    expect((await talkOf(ANN)).projects[0]!.named).toBe(0);
  });

  it('leaves out a project on its way out', async () => {
    await db.projects.markDeleting('p2', { startedAt: 't', requestedBy: 'ann', mode: 'permanent' });
    expect((await talkOf(ANN)).projects.map((project) => project.id)).toEqual(['p1']);
  });
});

describe('the talk, for someone on one of the owner\'s projects', () => {
  it('is that project\'s alone, without the owner\'s own chats about its plan', async () => {
    await room('channel-p1', [by('ann', 'hello', 5)], { kind: 'channel' });
    await room('of-the-plan', [koala('done', 6)], { projectId: undefined, treeId: 't1' });
    await room('channel-p2', [by('ann', 'elsewhere', 5)], { kind: 'channel', projectId: 'p2' });
    await read('bo', 'channel-p1', 0, 1);
    const { projects } = await talkOf(BO);
    expect(projects.map((project) => [project.id, project.unread, project.rooms.map((one) => one.room)])).toEqual([['p1', 1, ['general']]]);
    expect((await talkOf({ ...BO, collaboratesOn: [] })).projects).toEqual([]);
  });

  it('counts and shows nothing about builds to someone whose role does not show them', async () => {
    await room('channel-p1', [by('ann', 'shipping now', 1), live(2), koala('it went live', 3, { aboutBuilds: true })], { kind: 'channel' });
    await read('bo', 'channel-p1', 0, 1);
    const unseeing: HarnessUser = { ...BO, collaboratesOn: [{ project: 'p1', minus: ['see-builds'] }] };
    const without = (await talkOf(unseeing)).projects[0]!;
    expect([without.unread, without.last?.said]).toEqual([1, 'shipping now']);
    const withBuilds = (await talkOf(BO)).projects[0]!;
    expect([withBuilds.unread, withBuilds.last?.said]).toEqual([3, 'it went live']);
  });

  it('counts, in a room they never opened, only what was said since they first came, and names the room they were last in', async () => {
    await room('channel-p1', [by('ann', 'long ago', 1)], { kind: 'channel' });
    await room('chat-9', [by('ann', 'before', 2), by('ann', 'after', 9)]);
    await room('gone', [], {});
    expect((await talkOf(BO)).projects[0]).toMatchObject({ unread: 0 });
    expect((await talkOf(BO)).projects[0]).not.toHaveProperty('lastRoom');
    await read('bo', 'channel-p1', 1, 5);
    await read('bo', 'gone', 0, 7);
    const shop = (await talkOf(BO)).projects[0]!;
    expect(shop.unread).toBe(1);
    expect(shop.lastRoom).toEqual({ room: 'gone', at: at(7) });
    await db.engine.deleteConversation('gone');
    expect((await talkOf(BO)).projects[0]!.lastRoom).toEqual({ room: 'general', at: at(5) });
  });
});

describe('the unread messages that name a person', () => {
  it('are each told with where they were said, by whom and when, and are gone once read', async () => {
    const talk = new TalkService({ db });
    await room('channel-p1', [by('bo', 'hello', 1), by('bo', '@ann can you look?', 2)], { kind: 'channel' });
    await room('story-l1', [koala('@ann it is ready', 3)], { kind: 'item', title: 'Pay by card' });
    expect(await talk.naming(asPerson(ANN.id))).toEqual([
      { conversationId: 'channel-p1', messageId: 'bo-2', projectId: 'p1', project: 'Shop', room: 'general', title: '# general', by: 'bo@example.com', said: '@ann can you look?', at: at(2) },
      { conversationId: 'story-l1', messageId: 'koala-3', projectId: 'p1', project: 'Shop', room: 'story-l1', title: 'Pay by card', by: 'Koala', said: '@ann it is ready', at: at(3) },
    ]);
    await read('ann', 'channel-p1', 2, 4);
    expect((await talk.naming(asPerson(ANN.id))).map((named) => named.conversationId)).toEqual(['story-l1']);
  });

  it('cannot be told for someone with no account here', async () => {
    await expect(new TalkService({ db }).naming(asPerson('nobody'))).rejects.toThrow('has no account on this Koala');
  });
});
