import { describe, expect, it } from 'vitest';
import { routesInProcess } from '../../platform/testing/routes.js';
import type { AtRoot } from '../services/ProjectPeopleAtRoot.js';
import { koalaPeopleRouter, type KoalaPeopleRouterDeps } from './koala-people.js';

const OWNER = { id: 'ann', email: 'ann@example.com' };
const NOT_OWNER = 'Only the owner of this Koala manages the people on it.';

type Asks = NonNullable<KoalaPeopleRouterDeps['people']>;

const EVERYONE = {
  people: [{ personId: 'bo', email: 'bo@example.com', apps: [], projects: [{ projectId: 'p1', name: 'Shop as invited' }, { projectId: 'gone', name: 'Old notes' }, { projectId: 'going', name: 'Going as invited' }] }],
  invites: [{ id: 'i1', email: 'cy@example.com', projectId: 'p1', projectName: 'Shop as invited' }, { id: 'i2', email: 'cy@example.com', app: 'dep-books', appName: 'Books' }],
  apps: [{ app: 'dep-books', name: 'Books' }],
};

function rootSaying(answer?: { ok: false; status: 404 | 503; error: string }) {
  const asked: unknown[][] = [];
  const said = <T>(value: unknown, ...call: unknown[]): Promise<AtRoot<T>> => {
    asked.push(call);
    return Promise.resolve((answer ?? { ok: true, value }) as AtRoot<T>);
  };
  const people: Asks = {
    everyone: () => said(EVERYONE, 'everyone'),
    signIns: (before) => said({ signIns: [] }, 'signIns', before),
    removeEverywhere: (personId) => said({ removed: 2 }, 'removeEverywhere', personId),
    shareApp: (app, email, as) => said({ emailed: true }, 'shareApp', app, email, as),
    setAppRole: (app, personId, as) => said({ app, as }, 'setAppRole', app, personId, as),
    removeFromApp: (app, personId) => said({ removed: true }, 'removeFromApp', app, personId),
    withdrawAppInvite: (app, inviteId) => said({ withdrawn: true }, 'withdrawAppInvite', app, inviteId),
  };
  return { asked, people };
}

async function koala(people: Asks | undefined, user = OWNER) {
  const routes = await routesInProcess({
    prefix: '/api/koala-people',
    user,
    claims: { role: 'instance', instanceOwnerId: OWNER.id },
    router: (db) => koalaPeopleRouter({ db, people }),
  });
  await routes.db.projects.saveProject({ id: 'p1', name: 'Shop', ownerId: OWNER.id, createdAt: 't' } as never);
  await routes.db.projects.saveProject({ id: 'going', name: 'Going', ownerId: OWNER.id, createdAt: 't' } as never);
  expect(await routes.db.projects.markDeleting('going', { startedAt: 't' } as never)).toBe(true);
  const ways = () => [
    routes.get('/api/koala-people'),
    routes.delete('/api/koala-people/bo'),
    routes.post('/api/koala-people/apps/dep-books', { email: 'cy@example.com', as: 'admin' }),
    routes.put('/api/koala-people/apps/dep-books/bo', { as: 'admin' }),
    routes.delete('/api/koala-people/apps/dep-books/invites/i2'),
    routes.delete('/api/koala-people/apps/dep-books/bo'),
  ];
  return { routes, everyWay: async () => Promise.all(ways()) };
}

describe('the people on a Koala, as its owner manages them', () => {
  it('shows each project under the name it has now, and under the one it was shared as once it is gone or being deleted, leaving app invites as they are', async () => {
    const { routes } = await koala(rootSaying().people);
    const shown = await routes.get('/api/koala-people');
    expect([shown.status, shown.data]).toEqual([200, {
      people: [{ personId: 'bo', email: 'bo@example.com', apps: [], projects: [{ projectId: 'p1', name: 'Shop' }, { projectId: 'gone', name: 'Old notes' }, { projectId: 'going', name: 'Going as invited' }] }],
      invites: [{ id: 'i1', email: 'cy@example.com', projectId: 'p1', projectName: 'Shop' }, { id: 'i2', email: 'cy@example.com', app: 'dep-books', appName: 'Books' }],
      apps: [{ app: 'dep-books', name: 'Books' }],
    }]);
  });

  it('asks root for exactly the person, app, role and invite the owner named, and answers with what root said', async () => {
    const { asked, people } = rootSaying();
    const answers = await (await koala(people)).everyWay();
    expect(answers.slice(1).map((answer) => [answer.status, answer.data])).toEqual([
      [200, { removed: 2 }],
      [201, { emailed: true }],
      [200, { app: 'dep-books', as: 'admin' }],
      [200, { withdrawn: true }],
      [200, { removed: true }],
    ]);
    expect(asked).toHaveLength(6);
    expect(asked).toEqual(expect.arrayContaining([
      ['everyone'],
      ['removeEverywhere', 'bo'],
      ['shareApp', 'dep-books', 'cy@example.com', 'admin'],
      ['setAppRole', 'dep-books', 'bo', 'admin'],
      ['withdrawAppInvite', 'dep-books', 'i2'],
      ['removeFromApp', 'dep-books', 'bo'],
    ]));
  });

  it('passes on why root refused or could not be reached, whatever was asked', async () => {
    const down = { ok: false, status: 503, error: 'root cannot be reached: it refused the connection' } as const;
    const answers = await (await koala(rootSaying(down).people)).everyWay();
    expect(answers.map((answer) => [answer.status, answer.data])).toEqual(answers.map(() => [503, { error: down.error }]));
  });

  it('refuses everyone but the owner before root is asked anything', async () => {
    const { asked, people } = rootSaying();
    const answers = await (await koala(people, { id: 'bo', email: 'bo@example.com' })).everyWay();
    expect(answers.map((answer) => [answer.status, answer.data])).toEqual(answers.map(() => [403, { error: NOT_OWNER }]));
    expect(asked).toEqual([]);
  });

  it('says a Koala not signed in through root has no people on it', async () => {
    const answers = await (await koala(undefined)).everyWay();
    expect(answers.map((answer) => [answer.status, answer.data])).toEqual(answers.map(() => [404, { error: 'Only a Koala signed in through root has people on it' }]));
  });
});
