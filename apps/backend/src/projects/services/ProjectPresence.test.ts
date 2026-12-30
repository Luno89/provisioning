import { describe, expect, it, vi } from 'vitest';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { COLLABORATOR_ROLE, type Claim, type Principal } from '../../platform/lib/permissions.js';
import { HERE_CHANGED, PROJECT_LEFT, PROJECT_OPEN, ProjectPresence, ROOM_DENIED, SAY_TYPING, TYPING } from './ProjectPresence.js';

const person = (id: string, ...claims: Claim[]): Principal => ({ kind: 'person', id, claims: [{ role: 'person' }, ...claims] });
const ANN = person('ann', { role: 'instance-owner' });
const BO = person('bo', { role: 'collaborator', project: 'p1' });
const CY = person('cy', { role: 'collaborator', project: 'p2' });
const DI = person('di', { role: 'collaborator', project: 'p1', as: 'reader' });

async function koala(clock: 'its own' | 'counting' = 'counting') {
  const db = memoryDatabase();
  for (const id of ['p1', 'p2']) await db.projects.saveProjectInfo({ id, name: id, ownerId: 'ann', appType: 'local', createdAt: 'then', roles: [COLLABORATOR_ROLE, { id: 'reader', name: 'Reader', actions: [] }] });
  const room = { ownerId: 'ann', title: 'a room', messages: [], createdAt: 'then', updatedAt: 'then' };
  await db.engine.saveConversation({ ...room, id: 'channel-p1', kind: 'channel', projectId: 'p1' });
  await db.engine.saveConversation({ ...room, id: 'channel-p2', kind: 'channel', projectId: 'p2' });
  await db.engine.saveConversation({ ...room, id: 'anns-own' });
  const told: string[] = [];
  let minute = 0;
  const presence = new ProjectPresence({
    db,
    tell: ({ projectId, ownerId }, event, said) => { told.push(`${projectId} of ${ownerId}: ${event} ${JSON.stringify(said)}`); },
    ...(clock === 'counting' ? { now: () => new Date(Date.UTC(2026, 11, 28, 9, minute += 1)) } : {}),
  });
  const page = (id: string, principal: Principal) => {
    const held = { principal };
    const heard = new Map<string, (said: unknown) => void>();
    const said: unknown[][] = [];
    const cut: string[] = [];
    const followed = presence.page({ id, email: `${principal.id}@koala.test`, principal: () => held.principal, on: (event, hear) => { heard.set(event, hear); }, say: (event, what) => { said.push([event, what]); }, cutOff: () => { cut.push(id); } });
    return {
      said,
      cut,
      send: async (event: string, what?: unknown) => { heard.get(event)!(what); await followed.settled(); },
      renewed: async (now: Principal) => { held.principal = now; followed.renewed(); await followed.settled(); },
      closed: async () => { followed.closed(); await followed.settled(); },
    };
  };
  const visits = async (projectId: string) => Object.fromEntries((await db.projects.getVisits(projectId)).map((visit) => [visit.ownerId, visit.lastAt.slice(11, 16)]));
  return { db, presence, page, told, visits };
}

const here = (projectId: string) => `${projectId} of ann: ${HERE_CHANGED} ${JSON.stringify({ projectId })}`;
const typing = (projectId: string, ...who: [string, string][]) => `${projectId} of ann: ${TYPING} ${JSON.stringify({ projectId, typing: who.map(([id, conversationId]) => ({ conversationId, personId: id, email: `${id}@koala.test` })) })}`;

describe('who has a project open', () => {
  it('is each person once however many pages they have, until the last one goes, and keeps when they were last there', async () => {
    const { presence, page, told, visits } = await koala();
    const first = page('s1', BO);
    const second = page('s2', BO);
    await first.send(PROJECT_OPEN, { projectId: 'p1' });
    await second.send(PROJECT_OPEN, { projectId: 'p1' });
    expect([[...presence.here('p1')], [...presence.here('p2')]]).toEqual([['bo'], []]);
    expect(told).toEqual([here('p1')]);
    expect(await visits('p1')).toEqual({ bo: '09:01' });

    await first.send(PROJECT_LEFT);
    expect([...presence.here('p1')]).toEqual(['bo']);
    await second.closed();
    expect([...presence.here('p1')]).toEqual([]);
    expect(told).toEqual([here('p1'), here('p1')]);
    expect(await visits('p1')).toEqual({ bo: '09:02' });
  });

  it('is kept as there at the time it was', async () => {
    const { db, page } = await koala('its own');
    const before = new Date().toISOString();
    await page('s1', BO).send(PROJECT_OPEN, { projectId: 'p1' });
    const [visit] = await db.projects.getVisits('p1');
    expect([before, visit!.lastAt, new Date().toISOString()].sort()[1]).toBe(visit!.lastAt);
  });

  it('moves with a page that opens another project', async () => {
    const { presence, page, told } = await koala();
    const owner = page('s1', ANN);
    await owner.send(PROJECT_OPEN, { projectId: 'p1' });
    await owner.send(PROJECT_OPEN, { projectId: 'p2' });
    expect([[...presence.here('p1')], [...presence.here('p2')]]).toEqual([[], ['ann']]);
    expect(told).toEqual([here('p1'), here('p1'), here('p2')]);
  });

  it('never has someone who is not on the project, nobody signed in, or one that is being deleted, and tells their page so', async () => {
    const { db, presence, page, told } = await koala();
    const stranger = page('s1', CY);
    await stranger.send(PROJECT_OPEN, { projectId: 'p1' });
    await stranger.send(PROJECT_OPEN, { projectId: 7 });
    await stranger.send(PROJECT_OPEN);
    expect(stranger.said).toEqual([[ROOM_DENIED, { id: 'p1' }], [ROOM_DENIED, { id: 7 }], [ROOM_DENIED, {}]]);
    await db.projects.markDeleting('p1', { mode: 'archive', askedAt: 'then', askedBy: 'ann' } as never);
    const owner = page('s2', ANN);
    await owner.send(PROJECT_OPEN, { projectId: 'p1' });
    expect(owner.said).toEqual([[ROOM_DENIED, { id: 'p1' }]]);
    expect([[...presence.here('p1')], told]).toEqual([[], []]);
  });

  it('loses someone the owner took off the project while they had it open', async () => {
    const { presence, page, told } = await koala();
    const collaborator = page('s1', BO);
    await collaborator.send(PROJECT_OPEN, { projectId: 'p1' });
    await collaborator.send(SAY_TYPING, { conversationId: 'channel-p1', typing: true });
    await collaborator.renewed(CY);
    expect([...presence.here('p1')]).toEqual([]);
    expect(told.slice(2)).toEqual([typing('p1'), here('p1')]);
  });

  it('cuts off a page it could not follow, which then connects again and says what it has open, and follows that one', async () => {
    const { db, presence, page } = await koala();
    const refusing = vi.spyOn(db.projects, 'getProjects').mockRejectedValueOnce(new Error('the database is away'));
    const first = page('s1', BO);
    await first.send(PROJECT_OPEN, { projectId: 'p1' });
    expect([first.cut, [...presence.here('p1')]]).toEqual([['s1'], []]);
    await first.closed();
    refusing.mockRestore();
    const again = page('s2', BO);
    await again.send(PROJECT_OPEN, { projectId: 'p1' });
    expect([again.cut, [...presence.here('p1')]]).toEqual([[], ['bo']]);
  });

  it('keeps no visit to a project that was deleted for good while someone had it open', async () => {
    const { db, page, visits } = await koala();
    const owner = page('s1', ANN);
    await owner.send(PROJECT_OPEN, { projectId: 'p1' });
    await db.projects.removeProjectRecords('p1');
    await owner.closed();
    expect(await visits('p1')).toEqual({});
  });
});

describe('who is typing in a project\'s rooms', () => {
  it('is told to the project as it starts and stops, once per person and room, and to a page as it opens the project', async () => {
    const { page, told } = await koala();
    const owner = page('s1', ANN);
    const collaborator = page('s2', BO);
    const again = page('s3', BO);
    await collaborator.send(SAY_TYPING, { conversationId: 'channel-p1', typing: true });
    await collaborator.send(SAY_TYPING, { conversationId: 'channel-p1', typing: true });
    expect(told).toEqual([typing('p1', ['bo', 'channel-p1'])]);
    await again.send(SAY_TYPING, { conversationId: 'channel-p1', typing: true });
    await owner.send(PROJECT_OPEN, { projectId: 'p1' });
    expect(owner.said).toEqual([[TYPING, { projectId: 'p1', typing: [{ conversationId: 'channel-p1', personId: 'bo', email: 'bo@koala.test' }] }]]);
    await again.closed();
    await collaborator.send(SAY_TYPING, { conversationId: 'another', typing: false });
    await collaborator.send(SAY_TYPING, { conversationId: 'channel-p1', typing: false });
    expect(told.at(-1)).toBe(typing('p1'));
  });

  it('ends when the page moves to another room, and when its connection drops', async () => {
    const { page, told } = await koala();
    const owner = page('s1', ANN);
    await owner.send(SAY_TYPING, { conversationId: 'channel-p1', typing: true });
    await owner.send(SAY_TYPING, { conversationId: 'channel-p2', typing: true });
    await owner.closed();
    expect(told).toEqual([typing('p1', ['ann', 'channel-p1']), typing('p1'), typing('p2', ['ann', 'channel-p2']), typing('p2')]);
  });

  it('refuses whoever may not write there: another project\'s room, a role without messages, a chat that is on no project', async () => {
    const { page, told } = await koala();
    const refusedAt = async (who: Principal, conversationId: unknown) => {
      const asking = page(`of-${who.id}`, who);
      await asking.send(SAY_TYPING, { conversationId, typing: true });
      return asking.said;
    };
    expect(await refusedAt(CY, 'channel-p1')).toEqual([[ROOM_DENIED, { id: 'channel-p1' }]]);
    expect(await refusedAt(DI, 'channel-p1')).toEqual([[ROOM_DENIED, { id: 'channel-p1' }]]);
    expect(await refusedAt(BO, 'anns-own')).toEqual([[ROOM_DENIED, { id: 'anns-own' }]]);
    expect(await refusedAt(ANN, 'anns-own')).toEqual([[ROOM_DENIED, { id: 'anns-own' }]]);
    expect(await refusedAt(ANN, undefined)).toEqual([[ROOM_DENIED, {}]]);
    expect(told).toEqual([]);
  });
});
