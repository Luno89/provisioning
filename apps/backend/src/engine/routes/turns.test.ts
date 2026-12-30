import { beforeEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { Router } from 'express';
import { COLLABORATOR_ROLE, projectsOnly } from '../../platform/index.js';
import { COLLABORATOR_REACHES } from '../../projects/index.js';
import type { TurnLogEntry } from '../lib/turn-log.js';
import { TEST_USER } from '../../platform/routes/test-harness.js';
import { routesInProcess, type InProcessRoutes } from '../../platform/testing/routes.js';
import { RECENT_TURNS_HOURS, RECENT_TURNS_SHOWN, turnsRouter } from './turns.js';

type Log = Parameters<typeof turnsRouter>[0]['log'];

const at = '2026-10-05T00:00:00.000Z';
const entry = (seq: number, events: unknown[] = [], turnId = 'grove'): TurnLogEntry => ({ turnId, ownerId: TEST_USER.id, seq, at, events: events as never });
const started = (runId: string, parentRunId?: string) => ({ type: 'run.started', runId, at, agentId: 'a', loopId: 'l', ...(parentRunId ? { parentRunId } : {}) });

let log: ReturnType<typeof mock<Log>>;
let app: InProcessRoutes;
let held: { id: string; ownerId: string; roles: typeof COLLABORATOR_ROLE[] }[];
const projects = async () => held;

beforeEach(async () => {
  log = mock<Log>();
  held = [{ id: 'p1', ownerId: 'ann', roles: [COLLABORATOR_ROLE] }, { id: 'p2', ownerId: 'ann', roles: [COLLABORATOR_ROLE] }];
  app = await routesInProcess({ prefix: '/api/turns', router: () => turnsRouter({ log, projects, now: () => new Date('2026-10-05T12:00:00.000Z') }) });
});

describe('listing recent turns', () => {
  it('asks for the person\'s turns of the last day, a bounded number, and names the agent each ran', async () => {
    log.recent.mockResolvedValue([
      { turnId: 'r1', ownerId: TEST_USER.id, seq: 1, at, events: [started('r1') as never] },
      { turnId: 'r2', ownerId: TEST_USER.id, seq: 1, at, events: [] },
      { turnId: 'r3', ownerId: TEST_USER.id, seq: 1, at, events: [started('other') as never] },
    ]);

    expect(await app.get('/api/turns')).toMatchObject({ status: 200, data: { turns: [{ turnId: 'r1', at, agentId: 'a' }, { turnId: 'r2', at }, { turnId: 'r3', at }] } });
    expect(log.recent).toHaveBeenCalledWith(TEST_USER.id, new Date(new Date('2026-10-05T12:00:00.000Z').getTime() - RECENT_TURNS_HOURS * 3_600_000).toISOString(), RECENT_TURNS_SHOWN);
  });

  it('leaves the agent off a turn that began no run of its own', async () => {
    log.recent.mockResolvedValue([{ turnId: 'r2', ownerId: TEST_USER.id, seq: 1, at, events: [] }]);
    expect((await app.get<{ turns: object[] }>('/api/turns')).data.turns[0]).toEqual({ turnId: 'r2', at });
  });

  it('takes the time from the clock when none is given', async () => {
    const plain = await routesInProcess({ prefix: '/api/turns', router: () => turnsRouter({ log, projects }) });
    log.recent.mockResolvedValue([]);
    expect(await plain.get('/api/turns')).toMatchObject({ status: 200, data: { turns: [] } });
  });
});

describe('reading a turn\'s log', () => {
  it('gives the person\'s turn from after a position, without the owner on it', async () => {
    log.read.calledWith(TEST_USER.id, 'r1', 1).mockResolvedValue([entry(2, [], 'r1')]);
    const read = await app.get<{ entries: { seq: number }[] }>('/api/turns/r1?after=1');
    expect(read.data.entries.map((one) => one.seq)).toEqual([2]);
    expect(read.data.entries[0]).not.toHaveProperty('ownerId');
  });

  it('gives a collaborator a turn in a conversation of a project they are on, from its owner\'s log, and no other of the owner\'s turns', async () => {
    log.place.calledWith('channel-turn').mockResolvedValue({ ownerId: 'ann', conversationId: 'channel-p1', projectId: 'p1' });
    log.place.calledWith('other-project-turn').mockResolvedValue({ ownerId: 'ann', conversationId: 'channel-p2', projectId: 'p2' });
    log.place.calledWith('private-turn').mockResolvedValue({ ownerId: 'ann', conversationId: 'mine' });
    log.read.mockImplementation(async (ownerId, turnId) => (ownerId === 'ann' && turnId === 'channel-turn' ? [{ ...entry(1, [], 'channel-turn'), ownerId: 'ann' }] : []));
    app.setUser({ id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] });
    expect((await app.get<{ entries: { seq: number }[] }>('/api/turns/channel-turn')).data.entries.map((one) => one.seq)).toEqual([1]);
    await app.get('/api/turns/other-project-turn');
    await app.get('/api/turns/private-turn');
    expect(log.read.mock.calls.map(([ownerId, turnId]) => `${ownerId}:${turnId}`)).toEqual(['ann:channel-turn', 'bo:other-project-turn', 'bo:private-turn']);
  });

  it('gives a turn about builds to a role that sees builds and refuses one that does not, saying why, while a turn about anything else is given to both', async () => {
    const reviewer = { id: 'reviewer', name: 'Reviewer', actions: ['message', 'ask'] as const };
    held = [{ id: 'p1', ownerId: 'ann', roles: [COLLABORATOR_ROLE, { ...reviewer, actions: [...reviewer.actions] }] }];
    log.place.mockResolvedValue({ ownerId: 'ann', conversationId: 'channel-p1', projectId: 'p1' });
    log.aboutBuilds.mockImplementation(async (turnId) => turnId === 'build-turn');
    log.read.mockImplementation(async (ownerId, turnId) => [{ ...entry(1, [], turnId), ownerId }]);
    const read = async (turnId: string) => { const { status, data } = await app.get<{ entries?: unknown[]; error?: string }>(`/api/turns/${turnId}`); return [status, data.entries?.length ?? data.error]; };
    app.setUser({ id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] });
    expect([await read('build-turn'), await read('board-turn')]).toEqual([[200, 1], [200, 1]]);
    app.setUser({ id: 'cy', email: 'cy@example.com', collaboratesOn: [{ project: 'p1', as: 'reviewer' }] });
    expect([await read('build-turn'), await read('board-turn')]).toEqual([[403, 'Your role on this project does not let you see its builds and what is live.'], [200, 1]]);
    expect((await app.get('/api/turns/build-turn?under=child')).status).toBe(403);
    app.setUser({ id: 'ann', email: 'ann@example.com' });
    expect(await read('build-turn')).toEqual([200, 1]);
  });

  it('reads no turn of the owner\'s for a project this Koala no longer has, whatever the collaborator\'s claim says', async () => {
    log.place.calledWith('channel-turn').mockResolvedValue({ ownerId: 'ann', conversationId: 'channel-p1', projectId: 'p1' });
    log.read.mockResolvedValue([]);
    held = held.filter((project) => project.id !== 'p1');
    app.setUser({ id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] });
    await app.get('/api/turns/channel-turn');
    expect(log.read.mock.calls.map(([ownerId, turnId]) => `${ownerId}:${turnId}`)).toEqual(['bo:channel-turn']);
  });

  it('lets a collaborator through the guard of the owner\'s Koala to read a turn, never to list the owner\'s turns', async () => {
    log.read.mockResolvedValue([]);
    const guarded = await routesInProcess({
      prefix: '/api', user: { id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] }, claims: { role: 'instance', instanceOwnerId: 'ann' },
      router: () => Router().use(projectsOnly(COLLABORATOR_REACHES, 'ann')).use('/turns', turnsRouter({ log, projects })),
    });
    expect((await guarded.get('/api/turns/channel-turn')).status).toBe(200);
    expect((await guarded.get('/api/turns')).status).toBe(403);
  });

  it('reads from the start when no position is given', async () => {
    log.read.mockResolvedValue([]);
    await app.get('/api/turns/r1');
    expect(log.read).toHaveBeenCalledWith(TEST_USER.id, 'r1', 0);
  });

  it('refuses a position that is not a whole number of 0 or more, before the log is read', async () => {
    expect((await app.get('/api/turns/r1?after=-1')).status).toBe(400);
    expect((await app.get('/api/turns/r1?after=x')).status).toBe(400);
    expect((await app.get('/api/turns/r1?after=1.5')).status).toBe(400);
    expect(log.read).not.toHaveBeenCalled();
  });

  it('gives only one run and the runs it started, and says how far the log it read goes', async () => {
    log.read.mockResolvedValue([
      entry(1, [started('leaf-1', 'grove'), started('leaf-2', 'grove')]),
      entry(3, [started('leaf-1-exec', 'leaf-1'), { type: 'thinking', runId: 'leaf-2', at, nodeId: 'n', delta: 'not this story' }, { type: 'thinking', runId: 'leaf-1-exec', at, nodeId: 'n', delta: 'this story' }]),
      entry(4, [{ type: 'content', runId: 'grove', at, nodeId: 'n', delta: 'the tree' }]),
    ]);
    const read = await app.get<{ entries: { seq: number; events: { runId: string; delta?: string }[] }[]; through: number }>('/api/turns/grove?under=leaf-1');
    expect(read.data.through).toBe(4);
    expect(read.data.entries.map((one) => [one.seq, one.events.map((event) => event.runId)])).toEqual([[1, ['leaf-1']], [3, ['leaf-1-exec', 'leaf-1-exec']]]);
  });

  it('gives one run\'s own events without those of the runs it started, when it is asked for alone', async () => {
    log.read.mockResolvedValue([entry(1, [started('grove', 'person'), started('leaf-1', 'grove')]), entry(2, [{ type: 'thinking', runId: 'leaf-1', at, nodeId: 'n', delta: 'a story' }])]);
    const read = await app.get<{ entries: { seq: number; events: { runId: string }[] }[]; through: number }>('/api/turns/grove?under=grove&alone=true');
    expect(read.data).toMatchObject({ entries: [{ seq: 1, events: [{ runId: 'grove' }] }], through: 2 });
    expect(read.data.entries.flatMap((one) => one.events)).toHaveLength(1);
  });

  it('ignores an empty run to follow', async () => {
    log.read.mockResolvedValue([entry(1)]);
    expect((await app.get('/api/turns/grove?under=%20')).data).toMatchObject({ entries: [{ seq: 1 }] });
  });
});
