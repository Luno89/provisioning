import { describe, expect, it } from 'vitest';
import { COLLABORATOR_ROLE, shareKept, type ProjectRole, type ProjectShare } from '../../platform/lib/permissions.js';
import type { HarnessUser } from '../../platform/routes/test-harness.js';
import { routesInProcess, type RouteAnswer } from '../../platform/testing/routes.js';
import type { AtRoot, ProjectPeopleAtRoot } from '../services/ProjectPeopleAtRoot.js';
import { collaboratorOn } from '../testing/collaborator.js';
import { projectPeopleRouter } from './people.js';
import { heldOnProject, NOBODY_HERE, type HeardOnProject } from '../testing/held-on-project.js';

const OWNER: HarnessUser = { id: 'ann', email: 'ann@example.com' };
const BUILDER: ProjectRole = { id: 'builder', name: 'Builder', actions: ['message', 'ask', 'work', 'see-builds', 'approve-designs', 'build', 'promote'] };
type Member = { personId: string; email: string; joinedAt: string } & ProjectShare;
type ShareSet = { projectId: string; personId: string; change: ProjectShare & { narrowed: boolean } };
type Heard = HeardOnProject & { shares: ShareSet[] };

type Waiting = { email: string; as?: string };

function rootWith(members: Member[] | 'down', heard: Heard, invites: Waiting[] = []): Pick<ProjectPeopleAtRoot, 'list' | 'invite' | 'withdraw' | 'remove' | 'setShare'> {
  const refused = <T>(): Promise<AtRoot<T>> => Promise.resolve({ ok: false, status: 500, error: 'not asked here' });
  const down = { ok: false as const, status: 503, error: 'root cannot be reached: ECONNREFUSED' };
  return {
    list: <T>() => Promise.resolve<AtRoot<T>>(members === 'down' ? down : { ok: true, value: { members, invites } as T }),
    setShare: <T>(projectId: string, personId: string, change: ShareSet['change']) => {
      if (members === 'down') return Promise.resolve<AtRoot<T>>(down);
      heard.shares.push({ projectId, personId, change });
      const held = members.find((member) => member.personId === personId)!;
      return Promise.resolve<AtRoot<T>>({ ok: true, value: { personId, email: held.email, joinedAt: held.joinedAt, ...shareKept(change) } as T });
    },
    invite: refused, withdraw: refused, remove: refused,
  };
}

async function koala(user: HarnessUser, members: Member[] | 'down' = [], roles: ProjectRole[] = [COLLABORATOR_ROLE], invites: Waiting[] = []) {
  const heard: Heard = { ...heldOnProject(), shares: [] };
  const routes = await routesInProcess({ prefix: '/api/projects', user, claims: { role: 'instance', instanceOwnerId: 'ann' }, router: (db) => projectPeopleRouter({ db, people: rootWith(members, heard, invites), held: heard.held, presence: NOBODY_HERE }) });
  await routes.db.projects.saveProject({ id: 'p1', name: 'Shop', ownerId: 'ann', appType: 'gitapp', roles, createdAt: 't' });
  return { ...routes, heard };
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
    await refused([COLLABORATOR_ROLE, { ...BUILDER, actions: ['build', 'change'] }], 'Builder may not hold change: a role holds only message, ask, propose, work, see-builds, approve-designs, build, promote, see-secrets and see-env; seeing the project comes with every role, and only its owner changes it or invites people.');
    await refused('everyone', 'Send the project\'s roles as a list.');
    expect((await routes.db.projects.getProjects()).find((project) => project.id === 'p1')).toMatchObject({ roles: [COLLABORATOR_ROLE] });
  });

  it('keeps a role someone was invited with until the invite is withdrawn or taken up, and lets the standard role change under an invite that named none', async () => {
    const waiting = await koala(OWNER, [], [COLLABORATOR_ROLE, BUILDER], [{ email: 'dee@example.com', as: 'builder' }, { email: 'eve@example.com' }]);
    expect(plain(await waiting.put('/api/projects/p1/roles', { roles: [COLLABORATOR_ROLE] }))).toEqual({ status: 409, body: { error: 'dee@example.com is invited as Builder; withdraw the invite before removing it.' } });
    const { default: _standard, ...plainCollaborator } = COLLABORATOR_ROLE;
    expect(plain(await waiting.put('/api/projects/p1/roles', { roles: [plainCollaborator, { ...BUILDER, default: true }] }))).toMatchObject({ status: 200 });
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

  it('reaches whoever a change moves at once: their open page hears it, and those it narrows lose their runs\' grants on the project', async () => {
    const people: Member[] = [{ personId: 'bo', email: 'bo@example.com', joinedAt: 't', as: 'builder' }, { personId: 'cy', email: 'cy@example.com', joinedAt: 't' }, { personId: 'dee', email: 'dee@example.com', joinedAt: 't', as: 'builder', plus: ['build'] }];
    const routes = await koala(OWNER, people, [COLLABORATOR_ROLE, BUILDER]);
    await routes.put('/api/projects/p1/roles', { roles: [COLLABORATOR_ROLE, { ...BUILDER, actions: ['message', 'ask', 'work', 'see-builds', 'build'] }] });
    expect(routes.heard.narrowed).toEqual([{ projectId: 'p1', people: ['bo', 'dee'] }]);
    expect(routes.heard.changed).toEqual([['bo', 'dee']]);
    await routes.put('/api/projects/p1/roles', { roles: [{ ...COLLABORATOR_ROLE, actions: [...COLLABORATOR_ROLE.actions, 'propose'] }, { ...BUILDER, actions: ['message', 'ask', 'work', 'see-builds', 'build'] }] });
    expect(routes.heard.narrowed).toHaveLength(1);
    expect(routes.heard.changed.at(-1)).toEqual(['cy']);
    await routes.put('/api/projects/p1/roles', { roles: [{ ...COLLABORATOR_ROLE, name: 'Helper', actions: [...COLLABORATOR_ROLE.actions, 'propose'] }, { ...BUILDER, actions: ['message', 'ask', 'work', 'see-builds', 'build'] }] });
    expect(routes.heard.changed).toHaveLength(2);
  });
});

describe('the role a person holds on a project', () => {
  const ON_SHOP: Member[] = [{ personId: 'bo', email: 'bo@example.com', joinedAt: 't' }];

  it('gives someone on the project one of its roles and their own additions and removals, telling root whether it narrows what they may do', async () => {
    const routes = await koala(OWNER, ON_SHOP, [COLLABORATOR_ROLE, BUILDER]);
    expect(plain(await routes.put('/api/projects/p1/people/bo', { as: 'builder' }))).toEqual({ status: 200, body: { personId: 'bo', email: 'bo@example.com', joinedAt: 't', as: 'builder' } });
    expect(routes.heard.shares).toEqual([{ projectId: 'p1', personId: 'bo', change: { as: 'builder', narrowed: false } }]);
    await routes.put('/api/projects/p1/people/bo', { minus: ['work'], plus: ['see-env'] });
    expect(routes.heard.shares.at(-1)).toEqual({ projectId: 'p1', personId: 'bo', change: { plus: ['see-env'], minus: ['work'], narrowed: true } });
  });

  it('refuses a role the project does not keep and what no role may hold, and says when the person is not on the project or root cannot be reached', async () => {
    const routes = await koala(OWNER, ON_SHOP, [COLLABORATOR_ROLE, BUILDER]);
    expect(plain(await routes.put('/api/projects/p1/people/bo', { as: 'shipper' }))).toEqual({ status: 400, body: { error: 'Shop has no role called shipper.' } });
    expect(plain(await routes.put('/api/projects/p1/people/bo', { plus: ['change'] }))).toEqual({ status: 400, body: { error: 'A person\'s own additions and removals are from message, ask, propose, work, see-builds, approve-designs, build, promote, see-secrets and see-env.' } });
    expect(plain(await routes.put('/api/projects/p1/people/cy', { as: 'builder' }))).toEqual({ status: 404, body: { error: 'That person is not on this project' } });
    expect(routes.heard.shares).toEqual([]);
    const down = await koala(OWNER, 'down', [COLLABORATOR_ROLE, BUILDER]);
    expect(plain(await down.put('/api/projects/p1/people/bo', { as: 'builder' }))).toEqual({ status: 503, body: { error: 'root cannot be reached: ECONNREFUSED' } });
  });

  it('is its owner\'s alone: someone on the project is told why, anyone else that there is no such project', async () => {
    const member = await koala(collaboratorOn('p1'), ON_SHOP);
    expect(plain(await member.put('/api/projects/p1/people/bo', { as: 'collaborator' }))).toMatchObject({ status: 403 });
    expect(member.heard.shares).toEqual([]);
    const stranger = await koala({ id: 'di', email: 'di@example.com' }, ON_SHOP);
    expect(plain(await stranger.put('/api/projects/p1/people/bo', { as: 'collaborator' }))).toEqual({ status: 404, body: { error: 'Project not found' } });
  });
});
