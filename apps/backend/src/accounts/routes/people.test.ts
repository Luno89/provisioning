import { describe, expect, it } from 'vitest';
import { PERSON, routesInProcess } from '../../platform/testing/routes.js';
import { joinCodeIn, peopleAtRoot } from '../testing/people.js';
import { peopleRouter, type KoalaStanding } from './people.js';

const prefix = '/api/people';
const shop = { instanceId: 'inst-ann', ownerId: 'ann', projectId: 'p1', projectName: 'Shop' };

async function world(standing: KoalaStanding = { open: true }) {
  let atRoot: ReturnType<typeof peopleAtRoot> | undefined;
  const routes = await routesInProcess({
    prefix,
    user: PERSON,
    open: true,
    router: (db) => {
      atRoot = peopleAtRoot(db, { apps: { 'inst-ann': [{ app: 'odoo-1', name: 'Shop Odoo', projectId: 'p1', as: 'admin', address: 'https://shop.ann.example' }] } });
      return peopleRouter({ people: atRoot.people, standingOf: async () => standing });
    },
  });
  await routes.db.accounts.saveUser({ id: 'ann', email: 'ann@example.com', twoFactorEnabled: false, createdAt: 't', emailVerified: true });
  const { people, sent } = atRoot!;
  const invited = async (): Promise<string> => {
    await people.invite({ ...shop, email: PERSON.email });
    return joinCodeIn(sent.at(-1)!.message.text);
  };
  return { routes, invited };
}

describe('root\'s join page', () => {
  it('names the project and who invited the person, without signing in, and lets the invited account join', async () => {
    const { routes, invited } = await world();
    const code = await invited();
    const shown = await routes.get(`${prefix}/invitation/${code}`, { user: null });
    expect([shown.status, shown.data]).toEqual([200, { projectName: 'Shop', inviterEmail: 'ann@example.com', email: PERSON.email, state: 'open' }]);
    expect((await routes.get(`${prefix}/invitation/nonsense`, { user: null })).status).toBe(404);
    const joined = await routes.post(`${prefix}/join`, { code });
    expect([joined.status, joined.data]).toEqual([200, { instanceId: 'inst-ann', projectId: 'p1', projectName: 'Shop' }]);
    expect((await routes.post(`${prefix}/join`, { code })).status).toBe(410);
    expect((await routes.post(`${prefix}/join`, {})).status).toBe(400);
  });

  it('lists the projects a person is on and the apps that come with them, saying when the owner\'s Koala cannot be reached', async () => {
    const { routes, invited } = await world({ open: false, offlineSince: '2026-12-18T09:00:00.000Z' });
    expect((await routes.get(`${prefix}/projects`)).data).toEqual({ projects: [], apps: [] });
    await routes.post(`${prefix}/join`, { code: await invited() });
    expect((await routes.get(`${prefix}/projects`)).data).toEqual({
      projects: [{ instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', ownerEmail: 'ann@example.com', open: false, offlineSince: '2026-12-18T09:00:00.000Z' }],
      apps: [{ instanceId: 'inst-ann', app: 'odoo-1', name: 'Shop Odoo', address: 'https://shop.ann.example', ownerEmail: 'ann@example.com', open: false, offlineSince: '2026-12-18T09:00:00.000Z' }],
    });
  });
});

describe('leaving a project', () => {
  it('takes the person off the project they name, after which root no longer lists it, and refuses one they are not on', async () => {
    const { routes, invited } = await world();
    await routes.post(`${prefix}/join`, { code: await invited() });
    const left = await routes.delete(`${prefix}/projects/inst-ann/p1`);
    expect([left.status, left.data]).toEqual([200, {}]);
    expect((await routes.get(`${prefix}/projects`)).data).toEqual({ projects: [], apps: [] });
    const again = await routes.delete(`${prefix}/projects/inst-ann/p1`);
    expect([again.status, again.data]).toEqual([404, { error: 'You are not on that project' }]);
  });
});
