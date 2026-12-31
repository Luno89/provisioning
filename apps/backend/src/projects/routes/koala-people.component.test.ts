import { describe, expect, it } from 'vitest';
import { routesInProcess } from '../../platform/testing/routes.js';
import { koalaPeopleRouter } from './koala-people.js';
import { BOOKS, COLLABORATOR, KOALA_OWNER as OWNER, koalaAt, rootsClosedAfterEach, type RootServingPeople } from '../testing/root-people.js';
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
      apps: [],
    }]);
  });

  it('shares one app with someone on its own through root, with the app\'s normal role or one the owner picks, changes it, and takes it away', async () => {
    const root = await rootServing([BOOKS]);
    const routes = await koala(root.url);
    const shared = await routes.post('/api/koala-people/apps/dep-books', { email: COLLABORATOR.email });
    expect([shared.status, shared.data]).toEqual([201, expect.objectContaining({ emailed: true, invite: expect.objectContaining({ email: 'bo@example.com' }) as unknown })]);
    expect(root.sent.at(-1)).toMatchObject({ to: 'bo@example.com', message: { subject: 'ann@example.com shared Books with you on Koala' } });
    expect((await root.people.join(joinCodeIn(root.sent.at(-1)!.message.text), COLLABORATOR)).ok).toBe(true);
    const picked = await routes.post<{ invite: { id: string } }>('/api/koala-people/apps/dep-books', { email: 'cy@example.com', as: 'admin' });
    expect((await routes.get('/api/koala-people')).data).toEqual({
      people: [{ personId: 'bo', email: 'bo@example.com', projects: [], apps: [{ app: 'dep-books', name: 'Books', as: 'user', joinedAt: expect.any(String) as unknown }] }],
      invites: [expect.objectContaining({ email: 'cy@example.com', app: 'dep-books', appName: 'Books', as: 'admin' })],
      apps: [{ app: 'dep-books', name: 'Books', normal: 'user', admin: 'admin', choices: ['user', 'admin'] }],
    });

    const raised = await routes.put('/api/koala-people/apps/dep-books/bo', { as: 'admin' });
    expect([raised.status, raised.data]).toEqual([200, expect.objectContaining({ app: 'dep-books', as: 'admin' })]);
    expect((await routes.put('/api/koala-people/apps/dep-books/bo', { as: 'owner' })).data).toEqual({ error: 'Books has no role "owner"; its roles are user and admin' });
    expect((await routes.delete(`/api/koala-people/apps/dep-books/invites/${picked.data.invite.id}`)).status).toBe(200);

    expect((await routes.delete('/api/koala-people/apps/dep-books/bo')).status).toBe(200);
    expect(root.removed.map((entry) => entry.share.to)).toEqual([{ kind: 'app', id: 'dep-books', name: 'Books' }]);
    expect((await routes.get('/api/koala-people')).data).toMatchObject({ people: [], invites: [] });
    expect((await routes.delete('/api/koala-people/apps/dep-books/bo')).data).toEqual({ error: 'That app is not shared with that person' });
  });

  it('removes one person from everything on the Koala through root, which ends each of their shares', async () => {
    const root = await rootServing();
    const routes = await koala(root.url);
    await onBoth(root);
    const removed = await routes.delete('/api/koala-people/bo');
    expect([removed.status, removed.data]).toEqual([200, { removed: 2 }]);
    expect(await root.db.accounts.shares({ personId: 'bo' })).toEqual([]);
    expect((await routes.get('/api/koala-people')).data).toEqual({ people: [], invites: [], apps: [] });
    expect((await routes.delete('/api/koala-people/bo')).data).toEqual({ error: 'Nothing on this Koala is shared with that person' });
  });

  it('lets only the Koala\'s owner see or change who it shares with', async () => {
    const root = await rootServing();
    const routes = await koala(root.url, COLLABORATOR);
    for (const answer of [
      await routes.get('/api/koala-people'),
      await routes.delete('/api/koala-people/bo'),
      await routes.post('/api/koala-people/apps/dep-books', { email: 'cy@example.com' }),
      await routes.put('/api/koala-people/apps/dep-books/bo', { as: 'admin' }),
      await routes.delete('/api/koala-people/apps/dep-books/bo'),
      await routes.delete('/api/koala-people/apps/dep-books/invites/i1'),
    ]) {
      expect([answer.status, answer.data]).toEqual([403, { error: 'Only the owner of this Koala manages the people on it.' }]);
    }
  });

  it('shows the owner when and from where the people on this Koala signed in to it, also once they are no longer on it, and nothing of their other sign-ins or of another Koala\'s', async () => {
    const root = await rootServing();
    const routes = await koala(root.url);
    await onBoth(root);
    await root.db.accounts.saveUser({ ...COLLABORATOR, twoFactorEnabled: false, emailVerified: true, createdAt: 't' });
    await root.db.accounts.saveUser({ id: 'eve', email: 'eve@example.com', twoFactorEnabled: false, emailVerified: true, createdAt: 't' });
    const from = { address: '203.0.113.4', device: 'Firefox on Linux' };
    const here = { instanceId: 'inst-ann', ownerId: 'ann' };
    await root.security.record({ ownerId: 'bo', kind: 'signed-in', ...from, koala: { ...here, app: 'Books' } });
    await root.security.record({ ownerId: 'bo', kind: 'signed-in', ...from });
    await root.security.record({ ownerId: 'bo', kind: 'password-changed', ...from });
    await root.security.record({ ownerId: 'bo', kind: 'signed-in', ...from, koala: { instanceId: 'inst-cy', ownerId: 'cy' } });
    await root.security.record({ ownerId: 'eve', kind: 'signed-in', ...from, koala: here });
    await root.security.record({ ownerId: 'ann', kind: 'signed-in', ...from, koala: here });
    const signIns = async () => {
      const { status, data } = await routes.get<{ signIns: { person: string }[] }>('/api/koala-people/sign-ins');
      expect(status).toBe(200);
      return data.signIns.sort((one, other) => one.person.localeCompare(other.person));
    };
    const ofBo = { id: expect.any(String) as unknown, person: 'bo@example.com', at: expect.any(String) as unknown, ...from, app: 'Books' };
    const ofEve = { id: expect.any(String) as unknown, person: 'eve@example.com', at: expect.any(String) as unknown, ...from, noLongerHere: true };
    expect(await signIns()).toEqual([ofBo, ofEve]);
    expect((await routes.get('/api/koala-people/sign-ins?before=nonsense')).status).toBe(400);
    expect((await routes.delete('/api/koala-people/bo')).status).toBe(200);
    expect(await signIns()).toEqual([{ ...ofBo, noLongerHere: true }, ofEve]);
  });

  it('answers a collaborator who asks for the sign-ins as if there were none to ask for', async () => {
    const root = await rootServing();
    const refused = await (await koala(root.url, COLLABORATOR)).get('/api/koala-people/sign-ins');
    expect([refused.status, refused.data]).toEqual([404, { error: 'Not found' }]);
  });

  it('says why there is no one to manage where there is no root to keep them, and says root cannot be reached rather than guessing', async () => {
    const without = await routesInProcess({ prefix: '/api/koala-people', user: OWNER, claims: { role: 'instance', instanceOwnerId: 'ann' }, router: (db) => koalaPeopleRouter({ db, people: undefined }) });
    expect((await without.get('/api/koala-people')).data).toEqual({ error: 'Only a Koala signed in through root has people on it' });
    const down = await (await koala('http://127.0.0.1:9')).get<{ error: string }>('/api/koala-people');
    expect(down.status).toBe(503);
    expect(down.data.error).toMatch(/^root cannot be reached: /);
  });
});
