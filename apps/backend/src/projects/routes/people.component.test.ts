import { mock } from 'vitest-mock-extended';
import { afterEach, describe, expect, it } from 'vitest';
import { routesInProcess } from '../../platform/testing/routes.js';
import { ProjectPeopleAtRoot } from '../services/ProjectPeopleAtRoot.js';
import { projectPeopleRouter } from './people.js';
import { createProjectDeletionActivities, type ProjectArchive, type ProjectRemovalSteps, type ProjectWork } from '../../activities/DeleteProjectActivities.js';
import { DependencyDownError } from '../../platform/index.js';
import { rootServingPeople, type RootServingPeople } from '../testing/root-people.js';
import { joinCodeIn } from '../../accounts/testing/project-people.js';
import { COLLABORATOR_ROLE } from '../../platform/lib/permissions.js';
import { heldOnProject } from '../testing/held-on-project.js';

const OWNER = { id: 'ann', email: 'ann@example.com' };
const COLLABORATOR = { id: 'bo', email: 'bo@example.com' };
const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

async function rootServing(): Promise<RootServingPeople> {
  const root = await rootServingPeople(OWNER);
  closers.push(root.close);
  return root;
}

async function koala(rootUrl: string, user = OWNER) {
  const routes = await routesInProcess({
    prefix: '/api/projects',
    user,
    claims: { role: 'instance', instanceOwnerId: 'ann' },
    router: (db) => projectPeopleRouter({ db, people: new ProjectPeopleAtRoot({ rootUrl, instanceId: 'inst-ann', token: async () => 'service-token' }), held: heldOnProject().held }),
  });
  await routes.db.projects.saveProject({ id: 'p1', name: 'Shop', ownerId: 'ann', roles: [COLLABORATOR_ROLE], createdAt: 't' } as never);
  return routes;
}

describe('the people on a project, from its owner\'s Koala', () => {
  it('invites someone through root, lists them as waiting, and withdraws the invite', async () => {
    const root = await rootServing();
    const routes = await koala(root.url);
    const invited = await routes.post('/api/projects/p1/people', { email: 'bo@example.com' });
    expect([invited.status, invited.data]).toEqual([201, expect.objectContaining({ emailed: true })]);
    expect(root.sent.map((mail) => mail.to)).toEqual(['bo@example.com']);
    const listed = await routes.get<{ members: unknown[]; invites: Array<{ id: string; email: string }> }>('/api/projects/p1/people');
    expect(listed.data).toEqual({ members: [], invites: [expect.objectContaining({ email: 'bo@example.com' })] });
    expect((await routes.delete(`/api/projects/p1/invites/${listed.data.invites[0]!.id}`)).status).toBe(200);
    expect((await routes.get('/api/projects/p1/people')).data).toEqual({ members: [], invites: [] });
    expect((await routes.delete('/api/projects/p1/people/nobody')).data).toEqual({ error: 'That person is not on this project' });
  });

  it('gives someone on the project a role through root, which keeps it for their next sign-in and is told that it narrows', async () => {
    const root = await rootServing();
    const routes = await koala(root.url);
    await routes.db.projects.saveProjectInfo({ id: 'p1', roles: [COLLABORATOR_ROLE, { id: 'viewer', name: 'Viewer', actions: ['message'] }] });
    await routes.post('/api/projects/p1/people', { email: 'bo@example.com' });
    expect((await root.people.join(joinCodeIn(root.sent[0]!.message.text), COLLABORATOR)).ok).toBe(true);
    const set = await routes.put('/api/projects/p1/people/bo', { as: 'viewer' });
    expect([set.status, set.data]).toEqual([200, expect.objectContaining({ personId: 'bo', as: 'viewer' })]);
    expect(await root.db.accounts.projectMembers({ personId: 'bo' })).toEqual([expect.objectContaining({ projectId: 'p1', as: 'viewer' })]);
    expect(root.narrowed.map(({ member }) => [member.personId, member.as])).toEqual([['bo', 'viewer']]);
    expect((await routes.get('/api/projects/p1/people')).data).toMatchObject({ members: [{ personId: 'bo', as: 'viewer' }] });
  });

  it('says what root refused, and hides a project that is not there', async () => {
    const root = await rootServing();
    const routes = await koala(root.url);
    const refused = await routes.post('/api/projects/p1/people', { email: 'not an address' });
    expect([refused.status, refused.data]).toEqual([400, { error: 'That is not an email address; check it and try again' }]);
    expect((await routes.get('/api/projects/missing/people')).status).toBe(404);
  });

  it('lets only the owner see or change who is on it', async () => {
    const root = await rootServing();
    const routes = await koala(root.url, COLLABORATOR);
    expect((await routes.get('/api/projects/p1/people')).status).toBe(404);
    expect((await routes.post('/api/projects/p1/people', { email: 'cy@example.com' })).status).toBe(404);
  });

  it('says why no one can be put on a project where there is no root to keep them', async () => {
    const routes = await routesInProcess({ prefix: '/api/projects', user: OWNER, router: (db) => projectPeopleRouter({ db, people: undefined, held: undefined }) });
    expect((await routes.get('/api/projects/p1/people')).data).toEqual({ error: 'Only a Koala signed in through root has people on its projects' });
  });

  it('says root cannot be reached, and why, rather than guessing', async () => {
    const routes = await koala('http://127.0.0.1:9');
    const down = await routes.get<{ error: string }>('/api/projects/p1/people');
    expect(down.status).toBe(503);
    expect(down.data.error).toMatch(/^root cannot be reached: /);
  });
});

describe('deleting a project its owner shared', () => {
  const deletionTelling = (rootUrl: string) => createProjectDeletionActivities({
    work: mock<ProjectWork>(), removal: mock<ProjectRemovalSteps>(), archive: mock<ProjectArchive>(),
    told: { down: async () => undefined, back: async () => undefined, attempt: () => 1 },
    people: new ProjectPeopleAtRoot({ rootUrl, instanceId: 'inst-ann', token: async () => 'service-token' }),
  });

  it('tells root, which withdraws what is waiting and takes everyone off it', async () => {
    const root = await rootServing();
    const routes = await koala(root.url);
    expect((await routes.post('/api/projects/p1/people', { email: 'bo@example.com' })).status).toBe(201);
    expect(await deletionTelling(root.url).TellRootProjectDeletedActivity({ projectId: 'p1' })).toEqual({ told: 'root' });
    expect((await routes.get('/api/projects/p1/people')).data).toEqual({ members: [], invites: [] });
  });

  it('waits on root while it cannot be reached', async () => {
    await expect(deletionTelling('http://127.0.0.1:9').TellRootProjectDeletedActivity({ projectId: 'p1' })).rejects.toBeInstanceOf(DependencyDownError);
  });
});
