import { describe, expect, it } from 'vitest';
import { emptiedEachTime } from '../../platform/lib/test-database.js';
import type { MongoDB } from '../../platform/lib/mongo-db.js';
import type { Claim, Principal } from '../../platform/lib/permissions.js';
import type { UserMetadata } from '../../platform/lib/types.js';
import { collaboratorsRoom, CONVERSATION_MESSAGE, CONVERSATION_NOTICE, MESSAGE_CHANGED, notifyConversationMessage, notifyConversationNotice, notifyMessageChanged, peopleChangedAtRoot, PROJECT_PEOPLE_CHANGED, projectRoom, userRoom } from '../../engine-host/temporal/stream-worker.js';
import { browserSocket, closedAfterEach, hearing, servedBrowserSockets } from '../testing/wiring-world.js';
import { SessionSockets } from '../../platform/services/SessionSockets.js';
import { ConversationTurnService } from '../../engine/services/ConversationTurnService.js';
import { SESSION_CHANGED } from '@koala/engine-core/socket-again';

const fresh = await emptiedEachTime();
const closers = closedAfterEach();

const person = (id: string, claims: Claim[]): { user: UserMetadata; principal: Principal } => ({
  user: { id, email: `${id}@koala.test`, twoFactorEnabled: false, emailVerified: true, createdAt: 'then' },
  principal: { kind: 'person', id, claims: [{ role: 'person' }, ...claims] },
});

const PEOPLE: Record<string, ReturnType<typeof person>> = {
  'session=ann': person('ann', [{ role: 'instance-owner' }]),
  'session=bo': person('bo', [{ role: 'collaborator', project: 'p1' }]),
  'session=cy': person('cy', [{ role: 'collaborator', project: 'p2' }]),
};

const koalaServing = (db: MongoDB, sessionSockets?: SessionSockets) => servedBrowserSockets(db, (cookie) => {
  const held = cookie ? PEOPLE[cookie] : undefined;
  return held ? { ...held, sessionId: `${held.user.id}-session`, sessionAt: 0 } : undefined;
}, 'ann', closers, sessionSockets ? { sessionSockets } : {});

const LAST = 'everyone, last';

async function browserOf(url: string, cookie: string): Promise<{ heard: string[]; done: Promise<void> }> {
  const socket = await browserSocket(url, cookie, closers);
  const heard: string[] = [];
  const done = new Promise<void>((ended) => {
    for (const event of [CONVERSATION_MESSAGE, CONVERSATION_NOTICE, MESSAGE_CHANGED]) socket.on(event, ({ conversationId }: { conversationId: string }) => { heard.push(`${event} ${conversationId}`); });
    socket.on('changed', (what: string) => {
      if (what === LAST) ended();
      else heard.push(what);
    });
  });
  return { heard, done };
}

describe('what a browser hears of a project\'s channel', () => {
  it('hears its messages and notices on the project, and nothing on another project', async () => {
    const db = await fresh();
    const { url, io } = await koalaServing(db);
    const collaborator = await browserOf(url, 'session=bo');
    const elsewhere = await browserOf(url, 'session=cy');
    notifyConversationMessage(io)('ann', 'channel-p1', 'p1');
    notifyConversationNotice(io)('ann', 'channel-p1', 'p1');
    notifyConversationMessage(io)('ann', 'a-chat-of-anns');
    notifyMessageChanged(io)('ann', 'channel-p1', 'p1');
    notifyMessageChanged(io)('ann', 'a-chat-of-anns');
    io.emit('changed', LAST);
    await Promise.all([collaborator.done, elsewhere.done]);
    expect(collaborator.heard).toEqual([`${CONVERSATION_MESSAGE} channel-p1`, `${CONVERSATION_NOTICE} channel-p1`, `${MESSAGE_CHANGED} channel-p1`]);
    expect(elsewhere.heard).toEqual([]);
  });
});

describe('what a browser hears when someone on a project asks Koala in its channel', () => {
  it('is the ask, on the owner\'s page and on everyone\'s on the project, so each reads it and follows its run, and nothing on another project', async () => {
    const db = await fresh();
    const { url, io } = await koalaServing(db);
    await db.engine.saveConversation({ id: 'channel-p1', ownerId: 'ann', title: 'The shop', kind: 'channel', projectId: 'p1', messages: [], createdAt: 'then', updatedAt: 'then' });
    const owner = await browserOf(url, 'session=ann');
    const asker = await browserOf(url, 'session=bo');
    const elsewhere = await browserOf(url, 'session=cy');
    const turns = new ConversationTurnService({ store: db.engine, log: db.engine, running: async () => true, posted: notifyConversationMessage(io) });

    await turns.open({ ownerId: 'ann', conversationId: 'channel-p1', runId: 'run-1', message: '@koala does the card form match these notes?', askedBy: 'bo' });
    io.emit('changed', LAST);
    await Promise.all([owner.done, asker.done, elsewhere.done]);

    expect(owner.heard).toEqual([`${CONVERSATION_MESSAGE} channel-p1`]);
    expect(asker.heard).toEqual([`${CONVERSATION_MESSAGE} channel-p1`]);
    expect(elsewhere.heard).toEqual([]);
    expect(await db.engine.getConversation('ann', 'channel-p1')).toMatchObject({ liveTurn: { runId: 'run-1' }, messages: [{ role: 'user', author: { kind: 'person', id: 'bo' }, runId: 'run-1' }] });
  });
});

describe('what a browser at root hears when who is on a project changes', () => {
  it('reaches each person whose projects changed, and tells the project\'s Koala, and nobody else', async () => {
    const db = await fresh();
    const { url, io } = await koalaServing(db);
    const joined = await browserSocket(url, 'session=bo', closers);
    const heard = hearing<unknown>(joined, PROJECT_PEOPLE_CHANGED);
    const other = await browserSocket(url, 'session=cy', closers);
    const elsewhere = hearing<unknown>(other, PROJECT_PEOPLE_CHANGED);
    const last = hearing<string>(other, 'changed');
    const told: unknown[] = [];
    peopleChangedAtRoot(io, (instanceId, event, said) => { told.push({ instanceId, event, said }); })({ instanceId: 'inst-ann', projectId: 'p1', people: ['bo'] });
    expect(await heard.saidTimes(1)).toEqual([{}]);
    io.emit('changed', LAST);
    expect(await last.saidTimes(1)).toEqual([LAST]);
    expect(elsewhere.said).toEqual([]);
    expect(told).toEqual([{ instanceId: 'inst-ann', event: PROJECT_PEOPLE_CHANGED, said: { people: ['bo'] } }]);
  });
});

describe('a browser whose session here was renewed with other projects', () => {
  it('hears the new project\'s room at once, no longer the one it lost, and is told its session changed, while another browser is told nothing', async () => {
    const db = await fresh();
    const sessions = new SessionSockets();
    const { url, io } = await koalaServing(db, sessions);
    const bo = await browserOf(url, 'session=bo');
    const boSocket = await browserSocket(url, 'session=bo', closers);
    const told = hearing<unknown>(boSocket, SESSION_CHANGED);
    const other = await browserSocket(url, 'session=cy', closers);
    const otherTold = hearing<unknown>(other, SESSION_CHANGED);

    expect(sessions.renewed('bo-session', { kind: 'person', id: 'bo', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p3' }] })).toBe(2);

    expect(await told.saidTimes(1)).toEqual([{}]);
    io.to(projectRoom('p1')).emit('changed', 'the board of p1');
    io.to(projectRoom('p3')).emit('changed', 'the board of p3');
    io.to(collaboratorsRoom('ann')).emit('changed', 'the owner\'s trees');
    io.emit('changed', LAST);
    await bo.done;
    expect(bo.heard).toEqual(['the board of p3', 'the owner\'s trees']);
    expect(otherTold.said).toEqual([]);
  });
});

describe('what a browser hears about a project', () => {
  it('reaches whoever is on the project as it happens, and nobody on another project', async () => {
    const db = await fresh();
    const { url, io } = await koalaServing(db);
    const owner = await browserOf(url, 'session=ann');
    const collaborator = await browserOf(url, 'session=bo');
    const elsewhere = await browserOf(url, 'session=cy');
    io.to(projectRoom('p1')).emit('changed', 'the board of p1');
    io.to(userRoom('ann')).emit('changed', 'the owner alone');
    io.to(projectRoom('p2')).emit('changed', 'the board of p2');
    io.to(collaboratorsRoom('ann')).emit('changed', 'the owner\'s trees');
    io.to(collaboratorsRoom('someone-else')).emit('changed', 'another owner\'s trees');
    io.emit('changed', LAST);
    await Promise.all([owner.done, collaborator.done, elsewhere.done]);
    expect(collaborator.heard).toEqual(['the board of p1', 'the owner\'s trees']);
    expect(owner.heard).toEqual(['the owner alone']);
    expect(elsewhere.heard).toEqual(['the board of p2', 'the owner\'s trees']);
  });
});
