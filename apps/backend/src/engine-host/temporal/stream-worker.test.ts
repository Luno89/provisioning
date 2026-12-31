import { describe, it, expect, vi, afterEach } from 'vitest';
import { collaboratorsRoom, CONVERSATION_MESSAGE, CONVERSATION_NOTICE, createTurnLogBus, GROVE_CHANGED, KEPT_CHANGED, MESSAGE_CHANGED, notifyConversationMessage, notifyConversationNotice, notifyKeptChanged, notifyMessageChanged, notifyPeopleChanged, PROJECT_PEOPLE_CHANGED, notifyGroveChanged, notifyProjectDeletion, notifyRoomRead, notifyTurnLog, peopleChangedAtRoot, projectRoom, roomsOf, streamWorkerRun, TURN_LOG_CHANNEL, userRoom } from './stream-worker.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { asPerson, COLLABORATOR_ROLE, type Principal } from '../../platform/lib/permissions.js';
import { PROJECT_DELETION } from '../../projects/index.js';
import type { EngineEvent } from '@koala/agent-engine';
import type { TurnLogEntry } from '../../engine/lib/turn-log.js';

const at = '2026-10-05T00:00:00.000Z';

const rooms = () => {
  const sent: { room: string; channel: string; payload: unknown }[] = [];
  return { sent, io: { to: (room: string) => ({ emit: (channel: string, payload: unknown) => { sent.push({ room, channel, payload }); } }) } };
};

const NO_BUILDS = { aboutBuilds: async () => false, tell: async () => { throw new Error('nothing here is about builds'); } };

afterEach(() => { vi.useRealTimers(); });

describe('telling browsers where a project\'s deletion stands', () => {
  it('sends it to its owner\'s browsers and to those of the people on the project, and nobody else', () => {
    const { io, sent } = rooms();
    const event = { projectId: 'p1', progress: { seq: 1, phase: 'deleting' as const, work: [], parts: {} } };
    notifyProjectDeletion(io)('u1', event);
    expect(sent).toEqual([
      { room: userRoom('u1'), channel: PROJECT_DELETION, payload: event },
      { room: projectRoom('p1'), channel: PROJECT_DELETION, payload: event },
    ]);
  });
});

describe('telling the owner\'s browsers that who is on their projects changed', () => {
  it('tells the owner alone, never the people on the project', () => {
    const { io, sent } = rooms();
    notifyPeopleChanged(io)('u1');
    expect(sent).toEqual([{ room: userRoom('u1'), channel: PROJECT_PEOPLE_CHANGED, payload: {} }]);
  });
});

describe('the rooms a browser of this Koala is in', () => {
  it('puts the owner in their own room alone, and someone on projects in their own room, each project\'s room and the room of the owner\'s collaborators', () => {
    expect(roomsOf({ kind: 'person', id: 'ann', claims: [{ role: 'person' }, { role: 'instance-owner' }] }, 'ann')).toEqual([userRoom('ann')]);
    expect(roomsOf({ kind: 'person', id: 'bo', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }, { role: 'collaborator', project: 'p2' }] }, 'ann'))
      .toEqual([userRoom('bo'), projectRoom('p1'), projectRoom('p2'), collaboratorsRoom('ann')]);
  });

  it('puts someone on no project here in their own room alone, and on root, which has no owner, no one in a collaborators room', () => {
    expect(roomsOf({ kind: 'person', id: 'cy', claims: [{ role: 'person' }] }, 'ann')).toEqual([userRoom('cy')]);
    expect(roomsOf({ kind: 'person', id: 'bo', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }] }, undefined)).toEqual([userRoom('bo'), projectRoom('p1')]);
  });
});

describe('root telling a Koala who is on its projects', () => {
  it('names to the Koala the people whose projects there changed, and tells each of them at root', () => {
    const { io, sent } = rooms();
    const told: Array<{ instanceId: string; event: string; said: unknown }> = [];
    peopleChangedAtRoot(io, (instanceId, event, said) => { told.push({ instanceId, event, said }); })({ instanceId: 'inst-ann', projectId: 'p1', people: ['bo', 'cy'] });
    expect(told).toEqual([{ instanceId: 'inst-ann', event: PROJECT_PEOPLE_CHANGED, said: { people: ['bo', 'cy'] } }]);
    expect(sent).toEqual([
      { room: userRoom('bo'), channel: PROJECT_PEOPLE_CHANGED, payload: {} },
      { room: userRoom('cy'), channel: PROJECT_PEOPLE_CHANGED, payload: {} },
    ]);
  });
});

describe('telling browsers that a conversation has a new notice', () => {
  it('tells the owner\'s browsers, and those of the people on the project when it is the project\'s channel', () => {
    const { io, sent } = rooms();
    notifyConversationNotice(io)('u1', 'channel-p1', 'p1');
    notifyConversationNotice(io)('u1', 'private');
    expect(sent).toEqual([
      { room: userRoom('u1'), channel: CONVERSATION_NOTICE, payload: { conversationId: 'channel-p1' } },
      { room: projectRoom('p1'), channel: CONVERSATION_NOTICE, payload: { conversationId: 'channel-p1' } },
      { room: userRoom('u1'), channel: CONVERSATION_NOTICE, payload: { conversationId: 'private' } },
    ]);
  });
});

describe('telling browsers that a conversation has a new message', () => {
  it('tells the owner\'s browsers, and those of the people on the project when it is the project\'s', () => {
    const { io, sent } = rooms();
    notifyConversationMessage(io)('u1', 'channel-p1', 'p1');
    notifyConversationMessage(io)('u1', 'private');
    expect(sent).toEqual([
      { room: userRoom('u1'), channel: CONVERSATION_MESSAGE, payload: { conversationId: 'channel-p1' } },
      { room: projectRoom('p1'), channel: CONVERSATION_MESSAGE, payload: { conversationId: 'channel-p1' } },
      { room: userRoom('u1'), channel: CONVERSATION_MESSAGE, payload: { conversationId: 'private' } },
    ]);
  });
});

describe('telling browsers that a message was reacted to, changed or deleted', () => {
  it('tells the owner\'s browsers, and those of the people on the project when the conversation is the project\'s', () => {
    const { io, sent } = rooms();
    notifyMessageChanged(io)('u1', 'channel-p1', 'p1');
    notifyMessageChanged(io)('u1', 'private');
    expect(MESSAGE_CHANGED).toBe('message-changed');
    expect(sent).toEqual([
      { room: userRoom('u1'), channel: MESSAGE_CHANGED, payload: { conversationId: 'channel-p1' } },
      { room: projectRoom('p1'), channel: MESSAGE_CHANGED, payload: { conversationId: 'channel-p1' } },
      { room: userRoom('u1'), channel: MESSAGE_CHANGED, payload: { conversationId: 'private' } },
    ]);
  });
});

describe('telling a person\'s other pages how far they have read', () => {
  it('tells that person and nobody else on the project', () => {
    const { io, sent } = rooms();
    notifyRoomRead(io)('bo', 'channel-p1', 'p1');
    notifyRoomRead(io)('ann', 'private');
    expect(sent).toEqual([
      { room: userRoom('bo'), channel: 'read-changed', payload: { conversationId: 'channel-p1', projectId: 'p1' } },
      { room: userRoom('ann'), channel: 'read-changed', payload: { conversationId: 'private' } },
    ]);
  });
});

describe('telling browsers that an owner\'s trees changed', () => {
  it('tells the owner\'s browsers and those of the people on the owner\'s projects', () => {
    const { io, sent } = rooms();
    notifyGroveChanged(io)('u1');
    expect(sent).toEqual([
      { room: userRoom('u1'), channel: GROVE_CHANGED, payload: {} },
      { room: collaboratorsRoom('u1'), channel: GROVE_CHANGED, payload: {} },
    ]);
  });
});

describe('telling browsers about a turn', () => {
  const ownChat = async () => ({ ownerId: 'u1', conversationId: 'c1' });

  it('sends a written entry to its owner\'s browsers only, without the owner on it', async () => {
    const { io, sent } = rooms();
    await notifyTurnLog(io, ownChat, NO_BUILDS)({ turnId: 't1', ownerId: 'u1', seq: 3, events: [], at });

    expect(sent).toEqual([{ room: userRoom('u1'), channel: TURN_LOG_CHANNEL, payload: { turnId: 't1', seq: 3, events: [], at } }]);
  });

  it('sends a turn in a project\'s conversation to everyone on the project too, each entry in order, asking where the turn is once', async () => {
    const { io, sent } = rooms();
    const places = vi.fn(async (turnId: string) => (turnId === 't1' ? { ownerId: 'u1', conversationId: 'channel-p1', projectId: 'p1' } : undefined));
    const notify = notifyTurnLog(io, places, NO_BUILDS);
    const first = notify({ turnId: 't1', ownerId: 'u1', seq: 1, events: [], at });
    await Promise.all([first, notify({ turnId: 't1', ownerId: 'u1', seq: 2, events: [], at })]);

    expect(sent.filter(({ room }) => room === projectRoom('p1')).map(({ payload }) => (payload as { seq: number }).seq)).toEqual([1, 2]);
    expect(sent.filter(({ room }) => room === userRoom('u1'))).toHaveLength(2);
    expect(places).toHaveBeenCalledTimes(1);
  });

  it('from the entry that finds the turn about builds, sends it on the project only to those who see builds, in order, and has every page read the room again once', async () => {
    const { io, sent } = rooms();
    const told: string[] = [];
    const known = new Set<number>([3, 4]);
    let seq = 0;
    const notify = notifyTurnLog(io, async () => ({ ownerId: 'u1', conversationId: 'channel-p1', projectId: 'p1' }), {
      aboutBuilds: async () => { seq += 1; const asked = seq; for (let turn = asked; turn < 5; turn += 1) await Promise.resolve(); return known.has(asked); },
      tell: async (projectId, channel, said) => { told.push(`${projectId} ${channel} ${(said as { seq: number }).seq}`); },
    });
    await Promise.all([1, 2, 3, 4].map((each) => notify({ turnId: 't1', ownerId: 'u1', seq: each, events: [], at })));

    expect(sent.filter(({ room, channel }) => room === projectRoom('p1') && channel === TURN_LOG_CHANNEL).map(({ payload }) => (payload as { seq: number }).seq)).toEqual([1, 2]);
    expect(sent.filter(({ channel }) => channel === CONVERSATION_MESSAGE)).toEqual([{ room: projectRoom('p1'), channel: CONVERSATION_MESSAGE, payload: { conversationId: 'channel-p1' } }]);
    expect(told).toEqual([`p1 ${TURN_LOG_CHANNEL} 3`, `p1 ${TURN_LOG_CHANNEL} 4`]);
    expect(sent.filter(({ room }) => room === userRoom('u1'))).toHaveLength(4);
  });

  it('tells the project nothing of an entry it could not ask about, since whether it is about builds is not known', async () => {
    const { io, sent } = rooms();
    await notifyTurnLog(io, async () => ({ ownerId: 'u1', conversationId: 'channel-p1', projectId: 'p1' }), { aboutBuilds: async () => { throw new Error('the database is away'); }, tell: async () => undefined })({ turnId: 't1', ownerId: 'u1', seq: 1, events: [], at });
    expect(sent.map(({ room }) => room)).toEqual([userRoom('u1')]);
  });

  it('keeps going when a socket throws', () => {
    const io = { to: () => ({ emit: () => { throw new Error('socket went away'); } }) };
    expect(() => notifyTurnLog(io, ownChat, NO_BUILDS)({ turnId: 't1', ownerId: 'u1', seq: 1, events: [], at })).not.toThrow();
  });

  it('writes every event to its turn\'s log before any browser hears of it, and nothing goes out raw', async () => {
    vi.useFakeTimers();
    const { io, sent } = rooms();
    const written: TurnLogEntry[] = [];
    const bus = createTurnLogBus({ io, turnLogs: { appendTurnLog: async (entry) => { written.push(entry); }, lastTurnLogSeq: async () => 0, turnPlace: ownChat, turnAboutBuilds: NO_BUILDS.aboutBuilds, markTurnAboutBuilds: NO_BUILDS.tell, getRunGrantOfRun: async () => undefined }, projects: async () => [], tellWhoSeesBuilds: NO_BUILDS.tell });

    bus.emit({ type: 'content', runId: 't1', at, nodeId: 'turn', delta: 'hi', ownerId: 'u1', turnId: 't1' } as unknown as EngineEvent);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);

    expect(written).toHaveLength(1);
    expect(sent.map(({ channel }) => channel)).toEqual([TURN_LOG_CHANNEL]);
  });
});

describe('what Koala kept from a project\'s talk', () => {
  it('is told to the owner and the people on the project, naming only the project', () => {
    const { io, sent } = rooms();
    notifyKeptChanged(io)('ann', 'p1');
    expect(sent).toEqual([
      { room: userRoom('ann'), channel: KEPT_CHANGED, payload: { projectId: 'p1' } },
      { room: projectRoom('p1'), channel: KEPT_CHANGED, payload: { projectId: 'p1' } },
    ]);
  });
});

describe('a tool that tells of builds, called in a project\'s room', () => {
  const REVIEWER = { id: 'reviewer', name: 'Reviewer', actions: ['message' as const, 'ask' as const] };

  const roomAsked = async (askedBy: Principal, call: { name: string; args: string }) => {
    vi.useFakeTimers();
    const { engine } = memoryDatabase();
    await engine.saveConversation({ id: 'channel-p1', ownerId: 'ann', title: 'The shop', kind: 'channel', projectId: 'p1', messages: [], createdAt: at, updatedAt: at });
    await engine.saveRunGrant({ id: 'g1', ownerId: 'ann', personId: askedBy.id, runId: 't1', principal: askedBy, scope: { conversationId: 'channel-p1' }, startedBy: 'person', state: 'live', issuedAt: at });
    const { io, sent } = rooms();
    const markedWhenWritten: boolean[] = [];
    const told: unknown[] = [];
    const bus = createTurnLogBus({
      io,
      turnLogs: {
        appendTurnLog: async () => { markedWhenWritten.push(await engine.turnAboutBuilds('t1')); },
        lastTurnLogSeq: async () => 0,
        turnPlace: (turnId) => engine.turnPlace(turnId),
        turnAboutBuilds: (turnId) => engine.turnAboutBuilds(turnId),
        markTurnAboutBuilds: (turnId) => engine.markTurnAboutBuilds(turnId),
        getRunGrantOfRun: (runId) => engine.getRunGrantOfRun(runId),
      },
      projects: async () => [{ id: 'p1', ownerId: 'ann', roles: [COLLABORATOR_ROLE, REVIEWER] }],
      tellWhoSeesBuilds: async (_projectId, _channel, said) => { told.push(said); },
    });
    bus.emit({ type: 'tool.called', runId: 't1', at, nodeId: 'tools', callId: 'c1', ...call, ownerId: 'ann', turnId: 't1' } as unknown as EngineEvent);
    await vi.advanceTimersByTimeAsync(200);
    return { markedWhenWritten, told, toRoom: sent.filter(({ room, channel }) => room === projectRoom('p1') && channel === TURN_LOG_CHANNEL) };
  };

  it.each([
    ['Koala', { name: 'project_releases', args: '{"projectId":"p1"}' }],
    ['a coding agent through Koala\'s own server', { name: 'claude-code.other', args: 'mcp__koala__project_releases {"projectId":"p1"}' }],
  ])('marks the turn as about builds before the call %s made is written or told, so only those who see builds hear of it', async (_who, call) => {
    const { markedWhenWritten, told, toRoom } = await roomAsked(asPerson('ann'), call);
    expect(markedWhenWritten).toEqual([true]);
    expect(toRoom).toEqual([]);
    expect(told).toEqual([expect.objectContaining({ turnId: 't1', seq: 1 })]);
  });

  it('leaves a turn that calls something else as it was', async () => {
    const { markedWhenWritten, toRoom } = await roomAsked(asPerson('ann'), { name: 'read_tree', args: '{"note":"project_releases"}' });
    expect(markedWhenWritten).toEqual([false]);
    expect(toRoom).toHaveLength(1);
  });

  it('leaves the turn readable to the one asking when their role leaves builds out, since that call is refused and tells nothing', async () => {
    const reviewer: Principal = { kind: 'person', id: 'di', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1', as: 'reviewer' }] };
    const { markedWhenWritten, toRoom } = await roomAsked(reviewer, { name: 'project_releases', args: '{"projectId":"p1"}' });
    expect(markedWhenWritten).toEqual([false]);
    expect(toRoom).toHaveLength(1);
  });
});

const fakeWorker = () => {
  let state: 'INITIALIZED' | 'RUNNING' | 'DRAINING' | 'STOPPED' = 'INITIALIZED';
  let ended: () => void = () => undefined;
  const calls: string[] = [];
  return {
    calls,
    worker: {
      getState: () => state,
      run: () => { state = 'RUNNING'; calls.push('run'); return new Promise<void>((done) => { ended = () => { state = 'STOPPED'; done(); }; }); },
      shutdown: () => { if (state !== 'RUNNING') throw new Error(`Not running. Current state: ${state}`); state = 'DRAINING'; calls.push('shutdown'); },
    },
    finish: () => { ended(); },
  };
};

describe('the stream worker stopping with the backend', () => {
  it('stops taking work at once and is stopped only once the work it holds has finished', async () => {
    const { worker, calls, finish } = fakeWorker();
    const run = streamWorkerRun(() => undefined);
    run.started(worker);
    let stopped = false;
    const stopping = run.stop().then(() => { stopped = true; });
    expect(calls).toEqual(['run', 'shutdown']);
    await Promise.resolve();
    expect(stopped).toBe(false);
    finish();
    await stopping;
    expect(stopped).toBe(true);
  });

  it('never lets a worker that connects after the backend began stopping take work', async () => {
    const { worker, calls, finish } = fakeWorker();
    const run = streamWorkerRun(() => undefined);
    await run.stop();
    expect(run.stopping()).toBe(true);
    run.started(worker);
    expect(calls).toEqual(['run', 'shutdown']);
    finish();
  });

  it('says why when the worker ends in a failure while it stops', async () => {
    const said: string[] = [];
    const run = streamWorkerRun((line) => { said.push(line); });
    run.started({ getState: () => 'RUNNING', run: () => Promise.reject(new Error('the connection to Temporal broke')), shutdown: () => undefined });
    await run.stop();
    expect(said).toEqual(['[engine] stream worker stopped: the connection to Temporal broke']);
  });
});
