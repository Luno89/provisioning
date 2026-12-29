import { describe, expect, it } from 'vitest';
import { routesInProcess } from '../../platform/testing/routes.js';
import type { HarnessUser } from '../../platform/routes/test-harness.js';
import type { AtRoot, ProjectPeopleAtRoot } from '../services/ProjectPeopleAtRoot.js';
import { projectPeopleRouter } from './people.js';
import { heldOnProject } from '../testing/held-on-project.js';
import type { ProjectRole } from '../../platform/index.js';

const OWNER = { id: 'ann', email: 'ann@example.com' };
type Asked = [string, ...unknown[]];

function rootSaying(asked: Asked[]): Pick<ProjectPeopleAtRoot, 'list' | 'invite' | 'withdraw' | 'remove' | 'setShare'> {
  const said = <T>(...call: Asked): Promise<AtRoot<T>> => {
    asked.push(call);
    return Promise.resolve({ ok: true, value: { root: call[0] } as T });
  };
  return {
    list: (projectId) => said('list', projectId),
    invite: (projectId, projectName, email, as) => said('invite', projectId, projectName, email, ...(as === undefined ? [] : [as])),
    withdraw: (projectId, inviteId) => said('withdraw', projectId, inviteId),
    remove: (projectId, personId) => said('remove', projectId, personId),
    setShare: (projectId, personId, change) => said('setShare', projectId, personId, change),
  };
}

async function koala(user: HarnessUser, people: Pick<ProjectPeopleAtRoot, 'list' | 'invite' | 'withdraw' | 'remove' | 'setShare'> | undefined, here: string[] = []) {
  const routes = await routesInProcess({
    prefix: '/api/projects',
    user,
    claims: { role: 'instance', instanceOwnerId: 'ann' },
    router: (db) => projectPeopleRouter({ db, people, held: people ? heldOnProject().held : undefined, presence: { here: (projectId) => new Set(projectId === 'p1' ? here : []) } }),
  });
  await routes.db.projects.saveProject({ id: 'p1', name: 'Shop', ownerId: 'ann', createdAt: 't' } as never);
  return routes;
}

describe('the people on a project, asked of its Koala', () => {
  it('passes the owner\'s asks to root for the project they name, and answers with what root said', async () => {
    const asked: Asked[] = [];
    const routes = await koala(OWNER, rootSaying(asked));
    expect([(await routes.get('/api/projects/p1/people')).status, (await routes.get('/api/projects/p1/people')).data]).toEqual([200, { root: 'list' }]);
    expect((await routes.post('/api/projects/p1/people', { email: 'bo@example.com' })).status).toBe(201);
    expect((await routes.delete('/api/projects/p1/invites/i1')).status).toBe(200);
    expect((await routes.delete('/api/projects/p1/people/bo')).status).toBe(200);
    expect(asked).toEqual([['list', 'p1'], ['list', 'p1'], ['invite', 'p1', 'Shop', 'bo@example.com'], ['withdraw', 'p1', 'i1'], ['remove', 'p1', 'bo']]);
  });

  it('invites with the role the owner chose, and refuses a role the project does not have before root is asked', async () => {
    const asked: Asked[] = [];
    const routes = await koala(OWNER, rootSaying(asked));
    await routes.db.projects.saveProjectInfo({ id: 'p1', roles: [{ id: 'collaborator', name: 'Collaborator', actions: ['message', 'ask'], default: true }, { id: 'reviewer', name: 'Reviewer', actions: ['message'] }] });
    expect((await routes.post('/api/projects/p1/people', { email: 'bo@example.com', as: 'reviewer' })).status).toBe(201);
    const unknown = await routes.post('/api/projects/p1/people', { email: 'cy@example.com', as: 'builder' });
    expect([unknown.status, unknown.data]).toEqual([400, { error: 'Shop has no role called builder.' }]);
    const shapeless = await routes.post('/api/projects/p1/people', { email: 'cy@example.com', as: 3 });
    expect([shapeless.status, shapeless.data]).toEqual([400, { error: 'Send the role by its id.' }]);
    expect(asked).toEqual([['invite', 'p1', 'Shop', 'bo@example.com', 'reviewer']]);
  });

  it('tells a collaborator on the project that its people are the owner\'s to manage, and a stranger that there is no such project', async () => {
    const asked: Asked[] = [];
    const collaborator = await koala({ id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] }, rootSaying(asked));
    const refused = await collaborator.post('/api/projects/p1/people', { email: 'cy@example.com' });
    expect([refused.status, refused.data]).toEqual([403, { error: 'Only the owner invites people to this project.' }]);
    const stranger = await koala({ id: 'cy', email: 'cy@example.com' }, rootSaying(asked));
    const hidden = await stranger.get('/api/projects/p1/people');
    expect([hidden.status, hidden.data]).toEqual([404, { error: 'Project not found' }]);
    expect(asked).toEqual([]);
  });

  it('tells anyone on the project who is on it and the role each holds, without the invites that wait or anyone\'s own additions', async () => {
    const listing: Pick<ProjectPeopleAtRoot, 'list' | 'invite' | 'withdraw' | 'remove' | 'setShare'> = {
      ...rootSaying([]),
      list: <T>() => Promise.resolve<AtRoot<T>>({ ok: true, value: {
        members: [{ personId: 'bo', email: 'bo@example.com', joinedAt: 't1' }, { personId: 'cy', email: 'cy@example.com', joinedAt: 't2', as: 'reviewer', plus: ['see-env'] }, { personId: 'dee', email: 'dee@example.com', joinedAt: 't3', as: 'gone' }],
        invites: [{ id: 'i1', email: 'eve@example.com', createdAt: 't', expiresAt: 't' }],
      } as T }),
    };
    const roles: ProjectRole[] = [{ id: 'collaborator', name: 'Collaborator', actions: ['message', 'ask'], default: true }, { id: 'reviewer', name: 'Reviewer', actions: ['message'] }];
    const expected = {
      owner: { personId: 'ann', email: 'ann@example.com' },
      members: [{ personId: 'bo', email: 'bo@example.com', joinedAt: 't1', role: 'Collaborator' }, { personId: 'cy', email: 'cy@example.com', joinedAt: 't2', role: 'Reviewer' }, { personId: 'dee', email: 'dee@example.com', joinedAt: 't3' }],
    };
    for (const user of [OWNER, { id: 'cy', email: 'cy@example.com', collaboratesOn: ['p1'] }]) {
      const routes = await koala(user, listing);
      await routes.db.accounts.saveUser({ id: 'ann', email: 'ann@example.com', twoFactorEnabled: false, createdAt: 't', emailVerified: true });
      await routes.db.projects.saveProjectInfo({ id: 'p1', roles });
      const answer = await routes.get('/api/projects/p1/members');
      expect([answer.status, answer.data]).toEqual([200, expected]);
    }
  });

  it('says who of them has the project open now, and when each of the others last had', async () => {
    const listing: Parameters<typeof koala>[1] = {
      ...rootSaying([]),
      list: <T>() => Promise.resolve<AtRoot<T>>({ ok: true, value: { members: [{ personId: 'bo', email: 'bo@example.com', joinedAt: 't1' }, { personId: 'cy', email: 'cy@example.com', joinedAt: 't2' }, { personId: 'dee', email: 'dee@example.com', joinedAt: 't3' }] } as T }),
    };
    const routes = await koala({ id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] }, listing, ['bo']);
    await routes.db.accounts.saveUser({ id: 'ann', email: 'ann@example.com', twoFactorEnabled: false, createdAt: 't', emailVerified: true });
    await routes.db.projects.saveProjectInfo({ id: 'p1', roles: [] });
    await routes.db.projects.markVisit({ projectId: 'p1', personId: 'ann', at: '2026-12-28T09:00:00.000Z' });
    await routes.db.projects.markVisit({ projectId: 'p1', personId: 'cy', at: '2026-12-27T09:00:00.000Z' });
    await routes.db.projects.markVisit({ projectId: 'p2', personId: 'dee', at: '2026-12-27T09:00:00.000Z' });
    expect((await routes.get('/api/projects/p1/members')).data).toEqual({
      owner: { personId: 'ann', email: 'ann@example.com', lastHereAt: '2026-12-28T09:00:00.000Z' },
      members: [
        { personId: 'bo', email: 'bo@example.com', joinedAt: 't1', here: true },
        { personId: 'cy', email: 'cy@example.com', joinedAt: 't2', lastHereAt: '2026-12-27T09:00:00.000Z' },
        { personId: 'dee', email: 'dee@example.com', joinedAt: 't3' },
      ],
    });
  });

  it('hides a project\'s members from someone who is not on it, says when root could not be asked, and names only the owner on a Koala with no root', async () => {
    const asked: Asked[] = [];
    const stranger = await (await koala({ id: 'zed', email: 'zed@example.com', collaboratesOn: ['p2'] }, rootSaying(asked))).get('/api/projects/p1/members');
    expect([stranger.status, stranger.data]).toEqual([404, { error: 'Project not found' }]);
    expect(asked).toEqual([]);
    const down = { ...rootSaying([]), list: <T>() => Promise.resolve<AtRoot<T>>({ ok: false, status: 503, error: 'root cannot be reached: ECONNREFUSED' }) };
    const cutOff = await koala(OWNER, down);
    await cutOff.db.accounts.saveUser({ id: 'ann', email: 'ann@example.com', twoFactorEnabled: false, createdAt: 't', emailVerified: true });
    const unreached = await cutOff.get('/api/projects/p1/members');
    expect([unreached.status, unreached.data]).toEqual([503, { error: 'root cannot be reached: ECONNREFUSED' }]);
    const alone = await koala(OWNER, undefined);
    const ownerless = await alone.get('/api/projects/p1/members');
    expect([ownerless.status, ownerless.data]).toEqual([409, { error: 'The owner of Shop has no account on this Koala, so who is on it cannot be told.' }]);
    await alone.db.accounts.saveUser({ id: 'ann', email: 'ann@example.com', twoFactorEnabled: false, createdAt: 't', emailVerified: true });
    expect((await alone.get('/api/projects/p1/members')).data).toEqual({ owner: { personId: 'ann', email: 'ann@example.com' }, members: [] });
  });

  it('says a Koala not signed in through root has no people on its projects', async () => {
    const answer = await (await koala(OWNER, undefined)).get('/api/projects/p1/people');
    expect([answer.status, answer.data]).toEqual([404, { error: 'Only a Koala signed in through root has people on its projects' }]);
  });
});
