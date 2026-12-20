import { describe, expect, it } from 'vitest';
import { routesInProcess } from '../../platform/testing/routes.js';
import { koalaPeopleRouter } from './koala-people.js';
import { COLLABORATOR, KOALA_OWNER as OWNER, koalaAt, rootsClosedAfterEach, type RootServingPeople } from '../testing/root-people.js';
import { joinCodeIn } from '../../accounts/testing/people.js';
import { COLLABORATOR_ROLE } from '../../platform/lib/permissions.js';

const rootServing = rootsClosedAfterEach();

async function koala(rootUrl: string, user = OWNER) {
  const routes = await routesInProcess({
    prefix: '/api/koala-people',
    user,
    claims: { role: 'instance', instanceOwnerId: OWNER.id },
    router: (db) => koalaPeopleRouter({ db, people: koalaAt(rootUrl) }),
  });
  await routes.db.projects.saveProject({ id: 'p1', name: 'Shop', ownerId: 'ann', roles: [COLLABORATOR_ROLE], createdAt: 't' } as never);
  await routes.db.projects.saveProject({ id: 'p2', name: 'Blog renamed', ownerId: 'ann', roles: [COLLABORATOR_ROLE], createdAt: 't' } as never);
  return routes;
}

async function onBoth(root: RootServingPeople): Promise<void> {
  for (const [projectId, projectName] of [['p1', 'Shop'], ['p2', 'Blog']] as const) {
    const invited = await root.koala().invite(projectId, projectName, COLLABORATOR.email);
    expect(invited.ok).toBe(true);
    expect((await root.people.join(joinCodeIn(root.sent.at(-1)!.message.text), COLLABORATOR)).ok).toBe(true);
  }
}

describe('everyone the owner\'s Koala shares something with', () => {
  it('lists each person once with every project they are on under the name the project has now, and the invites waiting', async () => {
    const root = await rootServing();
    const routes = await koala(root.url);
    await onBoth(root);
    await root.koala().invite('p1', 'Shop', 'cy@example.com');
    const listed = await routes.get('/api/koala-people');
    expect([listed.status, listed.data]).toEqual([200, {
      people: [{ personId: 'bo', email: 'bo@example.com', apps: [], projects: [
        expect.objectContaining({ projectId: 'p1', name: 'Shop' }),
        expect.objectContaining({ projectId: 'p2', name: 'Blog renamed' }),
      ] }],
      invites: [expect.objectContaining({ email: 'cy@example.com', projectId: 'p1', projectName: 'Shop' })],
    }]);
  });

  it('removes one person from everything on the Koala through root, which ends each of their shares', async () => {
    const root = await rootServing();
    const routes = await koala(root.url);
    await onBoth(root);
    const removed = await routes.delete('/api/koala-people/bo');
    expect([removed.status, removed.data]).toEqual([200, { removed: 2 }]);
    expect(await root.db.accounts.shares({ personId: 'bo' })).toEqual([]);
    expect((await routes.get('/api/koala-people')).data).toEqual({ people: [], invites: [] });
    expect((await routes.delete('/api/koala-people/bo')).data).toEqual({ error: 'Nothing on this Koala is shared with that person' });
  });

  it('lets only the Koala\'s owner see or change who it shares with', async () => {
    const root = await rootServing();
    const routes = await koala(root.url, COLLABORATOR);
    for (const answer of [await routes.get('/api/koala-people'), await routes.delete('/api/koala-people/bo')]) {
      expect([answer.status, answer.data]).toEqual([403, { error: 'Only the owner of this Koala manages the people on it.' }]);
    }
  });

  it('says why there is no one to manage where there is no root to keep them, and says root cannot be reached rather than guessing', async () => {
    const without = await routesInProcess({ prefix: '/api/koala-people', user: OWNER, claims: { role: 'instance', instanceOwnerId: 'ann' }, router: (db) => koalaPeopleRouter({ db, people: undefined }) });
    expect((await without.get('/api/koala-people')).data).toEqual({ error: 'Only a Koala signed in through root has people on it' });
    const down = await (await koala('http://127.0.0.1:9')).get<{ error: string }>('/api/koala-people');
    expect(down.status).toBe(503);
    expect(down.data.error).toMatch(/^root cannot be reached: /);
  });
});
