import { beforeEach, describe, expect, it } from 'vitest';
import type { MemoryItem } from '../../memory/index.js';
import type { HarnessUser } from '../../platform/routes/test-harness.js';
import { projectReachIn } from '../lib/project-reach.js';
import type { FoundInTalk, KeptFromTalk } from '../lib/talk.js';
import { TalkService } from '../services/TalkService.js';
import { ANN, annsKoala, at, BO, by, CY, koala, LEE, type AnnsKoala } from '../testing/talk-world.js';
import { projectTalkRouter } from './project-talk.js';

let db: AnnsKoala['db'];
let app: AnnsKoala['app'];
let room: AnnsKoala['room'];

const kept = (id: string, text: string, conversationId: string | undefined, said: string[], minute: number, over: Partial<MemoryItem> = {}, aboutBuilds = false) =>
  db.memory.saveMemory({
    id, ownerId: 'ann', projectId: 'p1', scope: 'project', category: 'environment_facts', status: 'active', title: id, text, createdAt: at(minute), updatedAt: at(minute),
    ...(conversationId ? { provenance: { talk: { conversationId, by: said, at: at(minute), ...(aboutBuilds ? { aboutBuilds: true as const } : {}) } } } : {}),
    ...over,
  });

const keptAs = async (user: HarnessUser, projectId = 'p1') => {
  app.setUser(user);
  return app.get<{ kept: KeptFromTalk[] }>(`/api/projects/${projectId}/kept`);
};
const searchAs = async (user: HarnessUser, words: string, projectId = 'p1') => {
  app.setUser(user);
  return app.get<FoundInTalk>(`/api/projects/${projectId}/talk/search?q=${encodeURIComponent(words)}`);
};

beforeEach(async () => {
  ({ db, app, room } =await annsKoala((held, reached) => reached.use('/projects', projectTalkRouter({ talk: new TalkService({ db: held }), projectReach: projectReachIn(held.projects) }))));
  await room('channel-p1', [by('ann', 'the slips need the phone', 1), by('bo', 'under the address', 2)], { kind: 'channel', title: 'Shop' });
  await room('story-l1', [by('bo', 'the VAT number goes on every page', 3)], { kind: 'item', leafId: 'l1', title: 'Invoice footer' });
  await room('of-the-plan', [by('ann', 'the client pays late', 4)], { projectId: undefined, treeId: 't1', title: 'Of the plan' });});

describe('what Koala kept from a project\'s talk', () => {
  it('shows anyone on the project each memory with whose words it came from, when and in which room, newest first', async () => {
    await kept('m1', 'Slips show the phone under the address.', 'channel-p1', ['ann', 'bo'], 2);
    await kept('m2', 'Every invoice page carries the VAT number.', 'story-l1', ['bo'], 3);
    const answered = await keptAs(BO);
    expect(answered.status).toBe(200);
    expect(answered.data.kept).toEqual([
      { id: 'm2', text: 'Every invoice page carries the VAT number.', by: ['You'], at: at(3), room: 'story-l1', title: 'Invoice footer' },
      { id: 'm1', text: 'Slips show the phone under the address.', by: ['ann@example.com', 'You'], at: at(2), room: 'general', title: '# general' },
    ]);
  });

  it('says a memory came from Koala when nobody\'s words are behind it', async () => {
    await kept('m1', 'The feed is slow at night.', 'channel-p1', [], 2);
    expect((await keptAs(ANN)).data.kept.map((one) => one.by)).toEqual([['Koala']]);
  });

  it('leaves out what is retired, waiting, kept for everything, of another project, or not from the talk', async () => {
    await kept('retired', 'x', 'channel-p1', ['ann'], 1, { invalidAt: at(5) });
    await kept('waiting', 'x', 'channel-p1', ['ann'], 1, { status: 'pending_review' });
    await kept('global', 'x', 'channel-p1', ['ann'], 1, { scope: 'global' });
    await kept('elsewhere', 'x', 'channel-p1', ['ann'], 1, { projectId: 'p2' });
    await kept('from-a-run', 'x', undefined, [], 1);
    expect((await keptAs(ANN)).data.kept).toEqual([]);
  });

  it('shows only the owner what came from their own chat about the plan, or from a room since deleted', async () => {
    await kept('m1', 'The client pays late.', 'of-the-plan', ['ann'], 4);
    await kept('m2', 'Friday is release day.', 'gone', ['ann'], 1);
    expect((await keptAs(BO)).data.kept).toEqual([]);
    expect((await keptAs(ANN)).data.kept.map(({ id, room: place, title }) => [id, place, title])).toEqual([['m1', 'of-the-plan', 'Of the plan'], ['m2', undefined, 'a room since deleted']]);
  });

  it('keeps what came from talk of builds from a role that does not see builds', async () => {
    await kept('m1', 'The preview build needs more memory.', 'channel-p1', ['bo'], 2, {}, true);
    expect((await keptAs(LEE)).data.kept).toEqual([]);
    expect((await keptAs(BO)).data.kept).toHaveLength(1);
  });

  it('answers someone on another project as if this one did not exist', async () => {
    expect((await keptAs(CY)).status).toBe(404);
  });
});

describe('searching a project\'s talk', () => {
  it('finds every message that holds all the words, whatever their case and order, newest first, with its room, who said it and when', async () => {
    await room('chat-9', [koala('The address is on the slip, Phone too.', 6)], { title: 'Pricing ideas' });
    await room('story-l2', [by('ann', 'Phone below ADDRESS please', 5)], { kind: 'item', title: 'Slips' });
    const answered = await searchAs(BO, ' address   phone ');
    expect(answered.status).toBe(200);
    expect(answered.data).toEqual({
      more: 0,
      found: [
        { conversationId: 'chat-9', messageId: 'koala-6', room: 'chat-9', title: 'Pricing ideas', by: 'Koala', said: 'The address is on the slip, Phone too.', at: at(6) },
        { conversationId: 'story-l2', messageId: 'ann-5', room: 'story-l2', title: 'Slips', by: 'ann@example.com', said: 'Phone below ADDRESS please', at: at(5) },
      ],
    });
  });

  it('shows the part of a long message where the words are, and finds a file by its name', async () => {
    await room('chat-9', [by('ann', `${'before '.repeat(60)}the needle ${'after '.repeat(60)}`, 6), by('ann', '', 7, { attachments: [{ fileId: 'f', name: 'needle-sketch.png' }] })]);
    const { found } = (await searchAs(ANN, 'needle')).data;
    expect(found.map((one) => one.messageId)).toEqual(['ann-7', 'ann-6']);
    expect(found[0]!.said).toBe('needle-sketch.png');
    expect(found[1]!.said).toContain('the needle');
    expect(found[1]!.said.length).toBeLessThanOrEqual(200);
    expect(found[1]!.said).toMatch(/^….*…$/);
  });

  it('gives the newest fifty and says how many more there are', async () => {
    await room('chat-9', Array.from({ length: 53 }, (_, index) => by('ann', `needle ${index}`, 0, { id: `n${index}`, at: `2026-12-28T11:00:${String(index).padStart(2, '0')}.000Z` })));
    const { found, more } = (await searchAs(ANN, 'needle')).data;
    expect([found.length, found[0]!.messageId, more]).toEqual([50, 'n52', 3]);
  });

  it('never finds a deleted message, the owner\'s own chat for someone else, or talk of builds for a role that does not see them', async () => {
    await room('chat-9', [by('bo', 'needle', 6, { deletedAt: at(7) }), koala('needle in the preview build', 8, { aboutBuilds: true })]);
    await room('her-own', [by('ann', 'needle, privately', 4)], { projectId: undefined, treeId: 't1', title: 'Her own' });
    const seenBy = async (user: HarnessUser) => (await searchAs(user, 'needle')).data.found.map((one) => one.messageId);
    expect(await seenBy(LEE)).toEqual([]);
    expect(await seenBy(BO)).toEqual(['koala-8']);
    expect(await seenBy(ANN)).toEqual(['koala-8', 'ann-4']);
  });

  it('asks for words when there are none, and answers someone on another project as if this one did not exist', async () => {
    expect(await searchAs(ANN, '   ')).toMatchObject({ status: 400, data: { error: 'Say what to look for.' } });
    expect((await searchAs(CY, 'phone')).status).toBe(404);
  });
});
