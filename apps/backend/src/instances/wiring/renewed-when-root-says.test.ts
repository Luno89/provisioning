import { describe, expect, it } from 'vitest';
import { DEPENDENCIES, DependencyStates, type PersonThroughRoot, type SessionsRenewed } from '../../platform/index.js';
import { hearAlso, type Heard } from '../lib/instance-watch.js';
import { hearPeopleChanged, heldOnProjectThrough, renewedWhenRootSays } from './instances.js';
import { grantsOver } from '../../engine/testing/run-grants.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';

const root: Pick<PersonThroughRoot, 'renew'> = { renew: async () => 'kept' };

const lostMongo = () => Object.assign(new Error('connection to the replica set was refused'), { code: 'ECONNREFUSED' });

const sessionsAsked = (answers: Record<string, Array<SessionsRenewed | Error>> = {}) => {
  const asked: string[] = [];
  return {
    asked,
    sessions: {
      renewOf: async (sub: string, through: Pick<PersonThroughRoot, 'renew'>): Promise<SessionsRenewed> => {
        expect(through).toBe(root);
        asked.push(sub);
        const answer = answers[sub]?.shift() ?? { renewed: [`${sub}-laptop`], ended: [], kept: [] };
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
  };
};

const states = () => new DependencyStates({ process: 'backend', described: ['mongo', 'root'], now: () => new Date('2026-12-20T10:00:00.000Z'), log: () => undefined });

const settledSoon = () => new Promise((done) => { setImmediate(done); });

describe('a Koala hearing from root that the people on it changed', () => {
  it('tells the owner\'s open pages, so who is on a project shows at once, and renews the people root named', () => {
    const heard: Record<string, Heard> = {};
    const emitted: unknown[][] = [];
    const renewed: unknown[] = [];
    hearPeopleChanged(
      { hear: (event, handler) => hearAlso(heard, event, handler) },
      { to: (room) => ({ emit: (...said) => emitted.push([room, ...said]) }) },
      'ann',
      (said) => { renewed.push(said); },
    );
    heard['project-people:changed']!({ people: ['bo'] });
    expect(emitted).toEqual([['user:ann', 'project-people:changed', {}]]);
    expect(renewed).toEqual([{ people: ['bo'] }]);
  });
});

describe('a Koala told by root whose access here changed', () => {
  it('renews the sessions of each person root named, through root, and shows nothing wrong', async () => {
    const { asked, sessions } = sessionsAsked();
    const dependency = states();
    renewedWhenRootSays(sessions, root, dependency)({ people: ['bo', 'cy'] });
    await settledSoon();
    expect(asked).toEqual(['bo', 'cy']);
    expect(dependency.down()).toEqual([]);
  });

  it('shows root as saying what this Koala cannot read, under what needs attention, renewing no one', async () => {
    const { asked, sessions } = sessionsAsked();
    const dependency = states();
    const heard = renewedWhenRootSays(sessions, root, dependency);
    heard({ people: [7] });
    heard(undefined);
    await settledSoon();
    expect(asked).toEqual([]);
    expect(dependency.down()).toEqual([{
      dependency: 'root', name: DEPENDENCIES.root.name, since: '2026-12-20T10:00:00.000Z', process: 'backend', refused: true,
      reason: 'it said whose access here changed in a form this Koala cannot read ({"people":[7]}), so each of them keeps the access they had until their next renewal',
    }]);
  });

  it('renews again, once root answers again, the people whose sessions kept their access while root could not be asked', async () => {
    const { asked, sessions } = sessionsAsked({ bo: [{ renewed: [], ended: [], kept: ['bo-laptop'] }] });
    const dependency = states();
    renewedWhenRootSays(sessions, root, dependency)({ people: ['bo', 'cy'] });
    await settledSoon();
    expect(asked).toEqual(['bo', 'cy']);

    dependency.wentDown('root', 'it did not answer', '2026-12-20T10:00:00.000Z');
    dependency.answered('root');
    await settledSoon();
    expect(asked).toEqual(['bo', 'cy', 'bo']);

    dependency.wentDown('root', 'it did not answer', '2026-12-20T10:00:00.000Z');
    dependency.answered('root');
    await settledSoon();
    expect(asked).toEqual(['bo', 'cy', 'bo']);
  });

  it('shows the sessions\' store as down when it could not be read, and renews those people once it answers again', async () => {
    const { asked, sessions } = sessionsAsked({ cy: [lostMongo()] });
    const dependency = states();
    renewedWhenRootSays(sessions, root, dependency)({ people: ['bo', 'cy'] });
    await settledSoon();
    expect(dependency.down()).toEqual([expect.objectContaining({ dependency: 'mongo', since: '2026-12-20T10:00:00.000Z' })]);

    dependency.answered('mongo');
    await settledSoon();
    expect(asked).toEqual(['bo', 'cy', 'cy']);
    expect(dependency.down()).toEqual([]);
  });
});

describe('a Koala whose owner changed what a role on a project may do', () => {
  it('renews the sessions of whoever it moved, and revokes the grants of those it narrowed on that project alone', async () => {
    const { asked, sessions } = sessionsAsked();
    const grants = grantsOver(memoryDatabase().engine);
    const bo = { kind: 'person' as const, id: 'bo', claims: [{ role: 'person' as const }] };
    const onShop = await grants.issue({ ownerId: 'ann', runId: 'run-shop', principal: bo, startedBy: 'person', projectId: 'p1' });
    const onBlog = await grants.issue({ ownerId: 'ann', runId: 'run-blog', principal: bo, startedBy: 'person', projectId: 'p2' });
    const held = heldOnProjectThrough(renewedWhenRootSays(sessions, root, states()), grants);
    await held.narrowed('p1', ['bo']);
    held.changed(['bo', 'cy']);
    await settledSoon();
    expect(asked).toEqual(['bo', 'cy']);
    const narrowedSaid = expect.stringContaining('what their role on the project lets them do was narrowed') as unknown;
    expect(await grants.check(onShop.id, 'read_file', 'p1')).toEqual({ problem: narrowedSaid });
    expect(await grants.check(onBlog.id, 'read_file', 'p2')).toEqual({ principal: bo });
  });
});
