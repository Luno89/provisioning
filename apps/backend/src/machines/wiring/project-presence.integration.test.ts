import { describe, expect, it, vi } from 'vitest';
import { emptiedEachTime } from '../../platform/lib/test-database.js';
import type { MongoDB } from '../../platform/lib/mongo-db.js';
import { COLLABORATOR_ROLE } from '../../platform/lib/permissions.js';
import { SessionSockets } from '../../platform/services/SessionSockets.js';
import { HERE_CHANGED, PROJECT_LEFT, PROJECT_OPEN, ROOM_DENIED, SAY_TYPING, TYPING, type TypingSaid } from '../../projects/services/ProjectPresence.js';
import { browserSocket, closedAfterEach, hearing, peopleOfTwoProjects, servedBrowserSockets, signedInAmong } from '../testing/wiring-world.js';

const fresh = await emptiedEachTime();
const closers = closedAfterEach();

async function shop(db: MongoDB) {
  await db.projects.saveProjectInfo({ id: 'p1', name: 'Shop', ownerId: 'ann', appType: 'local', createdAt: 'then', roles: [COLLABORATOR_ROLE, { id: 'reader', name: 'Reader', actions: [] }] });
  await db.engine.saveConversation({ id: 'channel-p1', ownerId: 'ann', title: 'Shop', kind: 'channel', projectId: 'p1', messages: [], createdAt: 'then', updatedAt: 'then' });
  const sessions = new SessionSockets();
  const { url } = await servedBrowserSockets(db, signedInAmong(peopleOfTwoProjects('reader')), 'ann', closers, { sessionSockets: sessions });
  const page = async (cookie: string) => {
    const socket = await browserSocket(url, cookie, closers);
    return { socket, here: hearing<unknown>(socket, HERE_CHANGED), typing: hearing<TypingSaid>(socket, TYPING), denied: hearing<unknown>(socket, ROOM_DENIED) };
  };
  return { page, sessions, visited: async () => (await db.projects.getVisits('p1')).map((visit) => visit.ownerId).sort() };
}

const inTheChannel = (id: string) => ({ projectId: 'p1', typing: [{ conversationId: 'channel-p1', personId: id, email: `${id}@koala.test` }] });

describe('having a project open, over the browser\'s socket', () => {
  it('tells the owner and everyone on the project as someone comes, leaves and drops their connection, and nobody on another', async () => {
    const { page, visited } = await shop(await fresh());
    const [owner, collaborator, elsewhere] = [await page('session=ann'), await page('session=bo'), await page('session=cy')];
    collaborator.socket.emit(PROJECT_OPEN, { projectId: 'p1' });
    expect(await owner.here.saidTimes(1)).toEqual([{ projectId: 'p1' }]);
    expect(await collaborator.here.saidTimes(1)).toEqual([{ projectId: 'p1' }]);
    expect(await visited()).toEqual(['bo']);
    collaborator.socket.emit(PROJECT_LEFT);
    expect(await owner.here.saidTimes(2)).toHaveLength(2);
    collaborator.socket.emit(PROJECT_OPEN, { projectId: 'p1' });
    await owner.here.saidTimes(3);
    collaborator.socket.emit(SAY_TYPING, { conversationId: 'channel-p1', typing: true });
    expect(await owner.typing.saidTimes(1)).toEqual([inTheChannel('bo')]);

    collaborator.socket.disconnect();
    expect((await owner.typing.saidTimes(2)).at(-1)).toEqual({ projectId: 'p1', typing: [] });
    await owner.here.saidTimes(4);

    elsewhere.socket.emit(PROJECT_OPEN, { projectId: 'p1' });
    expect(await elsewhere.denied.saidTimes(1)).toEqual([{ id: 'p1' }]);
    expect([elsewhere.here.said, elsewhere.typing.said]).toEqual([[], []]);
    expect(await visited()).toEqual(['bo']);
  });

  it('lets a role that may not write have it open and see who is typing, but never be typing', async () => {
    const { page } = await shop(await fresh());
    const [owner, reader] = [await page('session=ann'), await page('session=di')];
    owner.socket.emit(SAY_TYPING, { conversationId: 'channel-p1', typing: true });
    expect(await reader.typing.saidTimes(1)).toEqual([inTheChannel('ann')]);
    reader.socket.emit(PROJECT_OPEN, { projectId: 'p1' });
    expect((await reader.typing.saidTimes(2)).at(-1)).toEqual(inTheChannel('ann'));
    reader.socket.emit(SAY_TYPING, { conversationId: 'channel-p1', typing: true });
    expect(await reader.denied.saidTimes(1)).toEqual([{ id: 'channel-p1' }]);
    expect(owner.typing.said).toEqual([inTheChannel('ann')]);
  });

  it('cuts off a page whose visit could not be kept, so it connects again and says anew what it has open, and leaves the others be', async () => {
    const db = await fresh();
    const { page, visited } = await shop(db);
    const [owner, collaborator] = [await page('session=ann'), await page('session=bo')];
    vi.spyOn(db.projects, 'markVisit').mockRejectedValueOnce(new Error('the database is not answering'));
    const cutOff = new Promise<void>((done) => { collaborator.socket.once('disconnect', () => { done(); }); });
    collaborator.socket.emit(PROJECT_OPEN, { projectId: 'p1' });
    await cutOff;
    expect(owner.socket.connected).toBe(true);

    const again = await page('session=bo');
    again.socket.emit(PROJECT_OPEN, { projectId: 'p1' });
    await again.here.saidTimes(1);
    expect(await visited()).toEqual(['bo']);
  });

  it('ends for someone whose session was renewed without the project', async () => {
    const { page, sessions } = await shop(await fresh());
    const [owner, collaborator] = [await page('session=ann'), await page('session=bo')];
    collaborator.socket.emit(PROJECT_OPEN, { projectId: 'p1' });
    collaborator.socket.emit(SAY_TYPING, { conversationId: 'channel-p1', typing: true });
    await owner.typing.saidTimes(1);
    sessions.renewed('bo-session', { kind: 'person', id: 'bo', claims: [{ role: 'person' }] });
    expect((await owner.typing.saidTimes(2)).at(-1)).toEqual({ projectId: 'p1', typing: [] });
    expect(await owner.here.saidTimes(2)).toHaveLength(2);
  });
});
