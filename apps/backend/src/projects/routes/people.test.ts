import { describe, expect, it } from 'vitest';
import { routesInProcess } from '../../platform/testing/routes.js';
import type { HarnessUser } from '../../platform/routes/test-harness.js';
import type { AtRoot, ProjectPeopleAtRoot } from '../services/ProjectPeopleAtRoot.js';
import { projectPeopleRouter } from './people.js';
import { heldOnProject } from '../testing/held-on-project.js';

const OWNER = { id: 'ann', email: 'ann@example.com' };
type Asked = [string, ...unknown[]];

function rootSaying(asked: Asked[]): Pick<ProjectPeopleAtRoot, 'list' | 'invite' | 'withdraw' | 'remove' | 'setShare'> {
  const said = <T>(...call: Asked): Promise<AtRoot<T>> => {
    asked.push(call);
    return Promise.resolve({ ok: true, value: { root: call[0] } as T });
  };
  return {
    list: (projectId) => said('list', projectId),
    invite: (projectId, projectName, email) => said('invite', projectId, projectName, email),
    withdraw: (projectId, inviteId) => said('withdraw', projectId, inviteId),
    remove: (projectId, personId) => said('remove', projectId, personId),
    setShare: (projectId, personId, change) => said('setShare', projectId, personId, change),
  };
}

async function koala(user: HarnessUser, people: Pick<ProjectPeopleAtRoot, 'list' | 'invite' | 'withdraw' | 'remove' | 'setShare'> | undefined) {
  const routes = await routesInProcess({
    prefix: '/api/projects',
    user,
    claims: { role: 'instance', instanceOwnerId: 'ann' },
    router: (db) => projectPeopleRouter({ db, people, held: people ? heldOnProject().held : undefined }),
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

  it('says a Koala not signed in through root has no people on its projects', async () => {
    const answer = await (await koala(OWNER, undefined)).get('/api/projects/p1/people');
    expect([answer.status, answer.data]).toEqual([404, { error: 'Only a Koala signed in through root has people on its projects' }]);
  });
});
