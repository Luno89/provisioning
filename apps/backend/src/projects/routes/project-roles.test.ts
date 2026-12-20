import { describe, expect, it } from 'vitest';
import { COLLABORATOR_ROLE, type ProjectRole } from '../../platform/lib/permissions.js';
import type { HarnessUser } from '../../platform/routes/test-harness.js';
import { routesInProcess, type RouteAnswer } from '../../platform/testing/routes.js';
import type { AtRoot, ProjectPeopleAtRoot } from '../services/ProjectPeopleAtRoot.js';
import { collaboratorOn } from '../testing/collaborator.js';
import { projectPeopleRouter } from './people.js';

const OWNER: HarnessUser = { id: 'ann', email: 'ann@example.com' };
const BUILDER: ProjectRole = { id: 'builder', name: 'Builder', actions: ['message', 'ask', 'work', 'see-builds', 'build', 'promote'] };
type Member = { personId: string; email: string; joinedAt: string; as?: string };

function rootWith(members: Member[] | 'down'): Pick<ProjectPeopleAtRoot, 'list' | 'invite' | 'withdraw' | 'remove'> {
  const refused = <T>(): Promise<AtRoot<T>> => Promise.resolve({ ok: false, status: 500, error: 'not asked here' });
  return {
    list: <T>() => Promise.resolve<AtRoot<T>>(members === 'down' ? { ok: false, status: 503, error: 'root cannot be reached: ECONNREFUSED' } : { ok: true, value: { members, invites: [] } as T }),
    invite: refused, withdraw: refused, remove: refused,
  };
}

async function koala(user: HarnessUser, members: Member[] | 'down' = []) {
  const routes = await routesInProcess({ prefix: '/api/projects', user, claims: { role: 'instance', instanceOwnerId: 'ann' }, router: (db) => projectPeopleRouter({ db, people: rootWith(members) }) });
  await routes.db.projects.saveProject({ id: 'p1', name: 'Shop', ownerId: 'ann', appType: 'gitapp', roles: [COLLABORATOR_ROLE], createdAt: 't' });
  return routes;
}

const plain = ({ status, data }: RouteAnswer) => ({ status, body: data });

describe('a project\'s roles, as its owner keeps them', () => {
  it('starts with Collaborator, and saves the roles the owner sets, kept on the project for every decision after', async () => {
    const routes = await koala(OWNER);
    expect(plain(await routes.get('/api/projects/p1/roles'))).toEqual({ status: 200, body: { roles: [COLLABORATOR_ROLE] } });
    const renamed = { ...COLLABORATOR_ROLE, name: 'Helper', actions: ['message', 'ask'] };
    expect(plain(await routes.put('/api/projects/p1/roles', { roles: [renamed, BUILDER] }))).toEqual({ status: 200, body: { roles: [renamed, BUILDER] } });
    expect((await routes.db.projects.getProjects()).find((project) => project.id === 'p1')).toMatchObject({ roles: [renamed, BUILDER] });
  });

  it('refuses roles it could not decide by, saying what is wrong, and changes nothing', async () => {
    const routes = await koala(OWNER);
    const refused = async (roles: unknown, error: string) => expect(plain(await routes.put('/api/projects/p1/roles', { roles }))).toEqual({ status: 400, body: { error } });
    await refused([], 'A project keeps at least one role.');
    await refused([{ ...COLLABORATOR_ROLE, default: undefined }], 'One role is the default, the one people get when they join.');
    await refused([COLLABORATOR_ROLE, { ...BUILDER, default: true }], 'One role is the default, the one people get when they join.');
    await refused([COLLABORATOR_ROLE, { ...BUILDER, id: 'collaborator' }], 'Two roles are both called collaborator; each role needs its own id.');
    await refused([COLLABORATOR_ROLE, { ...BUILDER, name: 'collaborator' }], 'Two roles are both named "collaborator"; each role needs its own name.');
    await refused([COLLABORATOR_ROLE, { ...BUILDER, name: ' ' }], 'Each role needs a name.');
    await refused([COLLABORATOR_ROLE, { ...BUILDER, id: 'Has Spaces' }], 'A role\'s id is lowercase letters, digits and dashes: "Has Spaces" is not.');
    await refused([COLLABORATOR_ROLE, { ...BUILDER, actions: ['build', 'change'] }], 'Builder may not hold change: a role holds only message, ask, propose, work, see-builds, build, promote, see-secrets and see-env; seeing the project comes with every role, and only its owner changes it or invites people.');
    await refused('everyone', 'Send the project\'s roles as a list.');
    expect((await routes.db.projects.getProjects()).find((project) => project.id === 'p1')).toMatchObject({ roles: [COLLABORATOR_ROLE] });
  });

  it('keeps a role someone holds until they hold another, naming them, and needs root to know who holds it', async () => {
    const held = await koala(OWNER, [{ personId: 'bo', email: 'bo@example.com', joinedAt: 't', as: 'builder' }, { personId: 'cy', email: 'cy@example.com', joinedAt: 't' }]);
    await held.put('/api/projects/p1/roles', { roles: [COLLABORATOR_ROLE, BUILDER] });
    expect(plain(await held.put('/api/projects/p1/roles', { roles: [COLLABORATOR_ROLE] }))).toEqual({ status: 409, body: { error: 'Builder is held by bo@example.com; give them another role before removing it.' } });
    const newDefault = { ...BUILDER, default: true as const };
    expect(plain(await held.put('/api/projects/p1/roles', { roles: [newDefault] }))).toEqual({ status: 409, body: { error: 'Collaborator is held by cy@example.com; give them another role before removing it.' } });
    const down = await koala(OWNER, 'down');
    await down.db.projects.saveProject({ id: 'p1', name: 'Shop', ownerId: 'ann', appType: 'gitapp', roles: [COLLABORATOR_ROLE, BUILDER], createdAt: 't' });
    expect(plain(await down.put('/api/projects/p1/roles', { roles: [COLLABORATOR_ROLE] }))).toEqual({ status: 503, body: { error: 'root cannot be reached: ECONNREFUSED' } });
    expect(plain(await down.put('/api/projects/p1/roles', { roles: [COLLABORATOR_ROLE, { ...BUILDER, name: 'Shipper' }] }))).toMatchObject({ status: 200 });
  });

  it('is its owner\'s alone: someone on the project is told why, anyone else that there is no such project', async () => {
    const member = await koala(collaboratorOn('p1'));
    expect(plain(await member.get('/api/projects/p1/roles'))).toEqual({ status: 403, body: { error: 'Only the owner can change this project.' } });
    expect(plain(await member.put('/api/projects/p1/roles', { roles: [COLLABORATOR_ROLE] }))).toEqual({ status: 403, body: { error: 'Only the owner can change this project.' } });
    const stranger = await koala({ id: 'di', email: 'di@example.com' });
    expect(plain(await stranger.get('/api/projects/p1/roles'))).toEqual({ status: 404, body: { error: 'Project not found' } });
  });
});
