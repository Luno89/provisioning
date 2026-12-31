import { describe, expect, it, vi } from 'vitest';
import { noteOnSpan } from '@koala/engine-core/telemetry';

vi.mock('@koala/engine-core/telemetry', async (actual) => ({ ...(await actual<object>()), noteOnSpan: vi.fn() }));
import {
  COLLABORATOR_ROLE, GRANTABLE_PROJECT_ACTIONS, PERMISSIONS, PROJECT_ACTIONS, allowed, authorize, claimsOf, clusterResource, principalOf, projectActionsOf, projectResource,
  type Claim, type Principal, type ProjectAction, type ProjectRole, type Resource, sessionPermissions, sessionView,
} from './permissions.js';

const person = (id: string, extra: Principal['claims'] = []): Principal => ({ kind: 'person', id, claims: [{ role: 'person' }, ...extra] });
const operator = person('op', [{ role: 'operator' }]);
const instanceOwner = person('owner', [{ role: 'operator' }, { role: 'instance-owner' }]);
const someone = person('someone');
const project = (id: string, ownerId: string | undefined, roles: readonly ProjectRole[] = [COLLABORATOR_ROLE]) => projectResource({ id, ownerId, roles });

describe('claimsOf', () => {
  it('gives the operator claim from the operator role on root', () => {
    expect(claimsOf({ id: 'a', roles: ['operator' as const] }, { role: 'root' })).toEqual([{ role: 'person' }, { role: 'operator' }]);
    expect(claimsOf({ id: 'a' }, { role: 'root' })).toEqual([{ role: 'person' }]);
  });

  it('makes the instance owner the operator of their instance by its owner id, whatever role is stored', () => {
    expect(claimsOf({ id: 'owner' }, { role: 'instance', instanceOwnerId: 'owner' }))
      .toEqual([{ role: 'person' }, { role: 'operator' }, { role: 'instance-owner' }]);
    expect(claimsOf({ id: 'other', roles: ['operator' as const] }, { role: 'instance', instanceOwnerId: 'owner' })).toEqual([{ role: 'person' }]);
    expect(claimsOf({ id: 'owner', roles: ['operator' as const] }, { role: 'instance' })).toEqual([{ role: 'person' }]);
  });

  it('builds a principal with them', () => {
    expect(principalOf({ id: 'a', roles: ['operator' as const] }, { role: 'root' })).toEqual({ kind: 'person', id: 'a', claims: [{ role: 'person' }, { role: 'operator' }] });
  });
});

describe('the permissions table', () => {
  it('lets only the operator act on the install, with a 403', () => {
    for (const action of Object.keys(PERMISSIONS.install) as (keyof typeof PERMISSIONS.install)[]) {
      expect(allowed(operator, action, { kind: 'install' }), action).toBe(true);
      expect(allowed(instanceOwner, action, { kind: 'install' }), action).toBe(true);
      expect(authorize(someone, action, { kind: 'install' }), action).toMatchObject({ allowed: false, status: 403 });
    }
  });

  it('shows whether the platform\'s own services answer only to whoever runs this Koala, saying why to anyone else', () => {
    expect(allowed(operator, 'see-platform-dependencies', { kind: 'install' })).toBe(true);
    expect(allowed(person('owner', [{ role: 'instance-owner' }]), 'see-platform-dependencies', { kind: 'install' })).toBe(true);
    expect(authorize(someone, 'see-platform-dependencies', { kind: 'install' })).toEqual({ allowed: false, status: 403, error: 'Only whoever runs this Koala sees whether the services it depends on answer.' });
  });

  it('lets anyone signed in hear when a service this Koala depends on changes state, as any of them may have been answered that it is down', () => {
    const collaborator = person('cy', [{ role: 'collaborator', project: 'p1' }]);
    for (const who of [operator, instanceOwner, someone, collaborator]) expect(allowed(who, 'hear', { kind: 'dependency-states' })).toBe(true);
    expect(authorize({ kind: 'person', id: 'anon', claims: [] }, 'hear', { kind: 'dependency-states' })).toEqual({ allowed: false, status: 403, error: 'Sign in to hear whether the services this Koala depends on answer again.' });
  });

  it('lets only whoever runs this Koala set it up again, saying why to anyone else', () => {
    expect(allowed(person('owner', [{ role: 'instance-owner' }]), 'set-up-again', { kind: 'install' })).toBe(true);
    expect(authorize(someone, 'set-up-again', { kind: 'install' })).toEqual({ allowed: false, status: 403, error: 'Only whoever runs this Koala sets it up again.' });
  });

  it('lets only the instance owner change the instance settings', () => {
    expect(allowed(instanceOwner, 'change', { kind: 'instance-settings' })).toBe(true);
    expect(authorize(operator, 'change', { kind: 'instance-settings' })).toMatchObject({ allowed: false, status: 403 });
    expect(allowed(someone, 'change', { kind: 'instance-settings' })).toBe(false);
  });

  it('lets only the instance owner manage the people it shares with, saying so to anyone else', () => {
    expect(allowed(instanceOwner, 'manage-people', { kind: 'instance-settings' })).toBe(true);
    expect(authorize(operator, 'manage-people', { kind: 'instance-settings' })).toEqual({ allowed: false, status: 403, error: 'Only the owner of this Koala manages the people on it.' });
    expect(allowed(person('cy', [{ role: 'collaborator', project: 'p1' }]), 'manage-people', { kind: 'instance-settings' })).toBe(false);
  });

  it('shows the sign-ins of the people on a Koala to its owner alone, and hides from anyone else that they are kept', () => {
    expect(allowed(instanceOwner, 'see-sign-ins', { kind: 'instance-settings' })).toBe(true);
    for (const other of [operator, someone, person('cy', [{ role: 'collaborator', project: 'p1' }])]) expect(authorize(other, 'see-sign-ins', { kind: 'instance-settings' })).toEqual({ allowed: false, status: 404, error: 'Not found' });
  });

  it('shows what happened to an account to its own person alone, not even to the operator', () => {
    expect(allowed(someone, 'see-security-events', { kind: 'account', id: 'someone' })).toBe(true);
    for (const other of [operator, instanceOwner]) expect(authorize(other, 'see-security-events', { kind: 'account', id: 'someone' })).toEqual({ allowed: false, status: 404, error: 'Not found' });
  });

  it('lets a person remove their own account, and only the operator anyone else\'s', () => {
    expect(allowed(someone, 'remove', { kind: 'account', id: 'someone' })).toBe(true);
    expect(authorize(someone, 'remove', { kind: 'account', id: 'other' })).toEqual({ allowed: false, status: 403, error: 'Only an admin can remove someone else\'s account' });
    expect(allowed(operator, 'remove', { kind: 'account', id: 'other' })).toBe(true);
  });

  it('keeps the cluster an instance runs in to its owner like any other, and from the operator who does not own it', () => {
    const koalas = clusterResource({ id: 'machine-desk', ownerId: 'owner' });
    for (const action of Object.keys(PERMISSIONS.cluster) as (keyof typeof PERMISSIONS.cluster)[]) {
      expect(allowed(instanceOwner, action, koalas), action).toBe(true);
      expect(authorize(someone, action, koalas), action).toMatchObject({ allowed: false, status: 404 });
      expect(allowed(operator, action, koalas), action).toBe(false);
    }
    expect(clusterResource({ id: 'machine-desk', ownerId: 'owner' })).toEqual({ kind: 'cluster', id: 'machine-desk', ownerId: 'owner' });
  });

  it('lets a check\'s space see and deploy to its own person\'s clusters only, and change or remove none', () => {
    const space = principalOf({ id: 'space-1', space: { person: 'owner' }, roles: ['operator'] }, { role: 'instance', instanceOwnerId: 'space-1' });
    expect(space.claims).toEqual([{ role: 'person' }, { role: 'space-of', person: 'owner' }]);
    const theirs = clusterResource({ id: 'machine-desk', ownerId: 'owner' });
    expect(allowed(space, 'see', theirs)).toBe(true);
    expect(allowed(space, 'deploy-to', theirs)).toBe(true);
    for (const action of ['see-everything', 'change', 'delete'] as const) expect(authorize(space, action, theirs), action).toMatchObject({ allowed: false, status: 404 });
    for (const action of ['see', 'deploy-to'] as const) expect(authorize(space, action, clusterResource({ id: 'machine-other', ownerId: 'someone-else' })), action).toMatchObject({ allowed: false, status: 404 });
    expect(allowed(space, 'see', clusterResource({ id: 'machine-nobody' }))).toBe(false);
  });

  it('keeps every other record to its owner, hiding it from anyone else, operator included', () => {
    const owned: Resource[] = [
      clusterResource({ id: 'c', ownerId: 'someone' }),
      { kind: 'deployment', ownerId: 'someone' },
      { kind: 'machine', ownerId: 'someone' },
      project('p', 'someone'),
      { kind: 'record', noun: 'conversation', ownerId: 'someone' },
      { kind: 'koala', ownerId: 'someone' },
    ];
    for (const resource of owned) {
      for (const action of Object.keys(PERMISSIONS[resource.kind]) as never[]) {
        expect(allowed(someone, action, resource), `${resource.kind} ${action}`).toBe(true);
        expect(authorize(person('other'), action, resource), `${resource.kind} ${action}`).toMatchObject({ allowed: false, status: resource.kind === 'deployment' && action === 'run' ? 403 : 404 });
        expect(allowed(operator, action, resource), `${resource.kind} ${action}`).toBe(false);
      }
    }
  });

  it('lets through to an app its owner and whoever holds an app claim on it, and keeps everything else of the app its owner\'s', () => {
    const app = { kind: 'deployment', id: 'dep-shop', ownerId: 'owner' } as const;
    const holder = person('cy', [{ role: 'collaborator', project: 'p1' }, { role: 'app', app: 'dep-shop', as: 'admin' }]);
    expect(allowed(person('owner'), 'use', app)).toBe(true);
    expect(allowed(holder, 'use', app)).toBe(true);
    expect(allowed(person('cy', [{ role: 'app', app: 'dep-shop', as: 'user' }]), 'use', app)).toBe(true);
    expect(authorize(person('cy', [{ role: 'app', app: 'dep-blog', as: 'admin' }]), 'use', app)).toEqual({ allowed: false, status: 404, error: 'Deployment not found' });
    expect(authorize(person('cy', [{ role: 'collaborator', project: 'p1' }]), 'use', app)).toEqual({ allowed: false, status: 404, error: 'Deployment not found' });
    expect(authorize(holder, 'use', { kind: 'deployment', ownerId: 'owner' })).toMatchObject({ allowed: false, status: 404 });
    for (const action of ['see', 'change', 'run'] as const) expect(allowed(holder, action, app), action).toBe(false);
  });

  it('lets a collaborator in the default role see the project they are on, work on it and see its builds, and nothing of another project or the Koala', () => {
    const collaborator = person('cy', [{ role: 'collaborator', project: 'p1' }]);
    const theirs = project('p1', 'owner');
    for (const action of ['see', 'message', 'ask', 'work', 'see-builds', 'approve-designs'] as const) expect(allowed(collaborator, action, theirs), action).toBe(true);
    for (const action of PROJECT_ACTIONS) expect(allowed(instanceOwner, action, theirs), action).toBe(true);
    for (const action of ['propose', 'change', 'invite', 'build', 'promote', 'see-secrets', 'see-env'] as const) {
      expect(authorize(collaborator, action, theirs), action).toMatchObject({ allowed: false, status: 403 });
    }
    expect(authorize(collaborator, 'invite', theirs)).toEqual({ allowed: false, status: 403, error: 'Only the owner invites people to this project.' });
    expect(authorize(collaborator, 'build', theirs)).toEqual({ allowed: false, status: 403, error: 'Your role on this project does not let you build it.' });
    expect(authorize(collaborator, 'see', project('p2', 'owner'))).toMatchObject({ allowed: false, status: 404 });
    expect(authorize(person('stranger'), 'see', theirs)).toMatchObject({ allowed: false, status: 404 });
    expect(authorize(person('stranger'), 'build', theirs)).toEqual({ allowed: false, status: 404, error: 'Project not found' });
    expect(authorize(collaborator, 'use', { kind: 'install' })).toEqual({ allowed: false, status: 403, error: 'Only the owner of this Koala uses it beyond the projects they share.' });
  });

  it('lets the owner and a collaborator on the project write in it and ask Koala there, and no one else', () => {
    const theirs = project('p1', 'owner');
    for (const action of ['message', 'ask'] as const) {
      expect(allowed(person('cy', [{ role: 'collaborator', project: 'p1' }]), action, theirs), action).toBe(true);
      expect(allowed(instanceOwner, action, theirs), action).toBe(true);
      expect(authorize(person('cy', [{ role: 'collaborator', project: 'p2' }]), action, theirs), action).toMatchObject({ allowed: false, status: 404 });
      expect(authorize(person('stranger'), action, theirs), action).toMatchObject({ allowed: false, status: 404 });
    }
  });

  it('gives a record with no owner to nobody', () => {
    expect(allowed(operator, 'see', project('p', undefined))).toBe(false);
    expect(allowed(someone, 'see', project('p', ''))).toBe(false);
  });

  it('lets a workflow\'s owner and the operator see and cancel it', () => {
    for (const action of ['see', 'cancel'] as const) {
      expect(allowed(someone, action, { kind: 'workflow', owner: 'someone' })).toBe(true);
      expect(allowed(operator, action, { kind: 'workflow', owner: 'someone' })).toBe(true);
      expect(authorize(person('other'), action, { kind: 'workflow', owner: 'someone' })).toMatchObject({ allowed: false, status: 404 });
      expect(allowed(someone, action, { kind: 'workflow' })).toBe(false);
    }
  });

  it('lets any signed-in person read and refresh model tool parsers, refusing a principal without a person claim', () => {
    for (const action of ['read', 'refresh'] as const) {
      expect(allowed(someone, action, { kind: 'model-parsers' })).toBe(true);
      expect(allowed(operator, action, { kind: 'model-parsers' })).toBe(true);
      expect(authorize({ kind: 'person', id: 'anon', claims: [] }, action, { kind: 'model-parsers' })).toMatchObject({ allowed: false, status: 403 });
    }
  });
});

describe('a project\'s roles', () => {
  const builder: ProjectRole = { id: 'builder', name: 'Builder', actions: ['message', 'ask', 'work', 'see-builds', 'build', 'promote'] };
  const p1 = project('p1', 'owner', [COLLABORATOR_ROLE, builder]);
  const member = (extra: { as?: string; plus?: readonly ProjectAction[]; minus?: readonly ProjectAction[] } = {}) => person('cy', [{ role: 'collaborator', project: 'p1', ...extra } as Claim]);
  const IN_DEFAULT = ['see', 'message', 'ask', 'work', 'see-builds', 'approve-designs'];
  const AS_BUILDER = ['see', 'message', 'ask', 'work', 'see-builds', 'build', 'promote'];
  const OWNERS_ALONE = ['change', 'invite'];

  it('starts every project with one role, Collaborator, the default, which may talk, ask Koala, work the board, see builds and approve designs', () => {
    expect(COLLABORATOR_ROLE).toEqual({ id: 'collaborator', name: 'Collaborator', actions: ['message', 'ask', 'work', 'see-builds', 'approve-designs'], default: true });
  });

  it('lets a role give every project permission but changing the project and managing its people, which stay the owner\'s', () => {
    expect([...GRANTABLE_PROJECT_ACTIONS].sort()).toEqual(['approve-designs', 'ask', 'build', 'message', 'promote', 'propose', 'see-builds', 'see-env', 'see-secrets', 'work']);
    expect([...PROJECT_ACTIONS].sort()).toEqual(['approve-designs', 'ask', 'build','change', 'invite', 'message', 'promote', 'propose', 'see', 'see-builds', 'see-env', 'see-secrets', 'work']);
  });

  for (const action of PROJECT_ACTIONS) {
    it(`decides ${action} for the owner, each kind of member, someone on another project and a stranger`, () => {
      expect(allowed(person('owner'), action, p1), 'owner').toBe(true);
      expect(allowed(member(), action, p1), 'default role').toBe(IN_DEFAULT.includes(action));
      expect(allowed(member({ as: 'builder' }), action, p1), 'builder').toBe(AS_BUILDER.includes(action));
      expect(allowed(member({ plus: [action] }), action, p1), 'added').toBe(!OWNERS_ALONE.includes(action));
      expect(allowed(member({ as: 'builder', minus: [action] }), action, p1), 'taken away').toBe(action === 'see');
      expect(allowed(member({ as: 'a-role-since-removed' }), action, p1), 'role gone').toBe(action === 'see');
      expect(authorize(person('cy', [{ role: 'collaborator', project: 'p2' }]), action, p1), 'another project').toMatchObject({ allowed: false, status: 404, error: 'Project not found' });
      expect(authorize(person('stranger'), action, p1), 'stranger').toMatchObject({ allowed: false, status: 404, error: 'Project not found' });
    });
  }

  it('tells a member refused by their role what their role does not let them do, never hiding the project they can see', () => {
    expect(authorize(member({ minus: ['work'] }), 'work', p1)).toEqual({ allowed: false, status: 403, error: 'Your role on this project does not let you work on its board and plans.' });
    expect(authorize(member({ minus: ['message'] }), 'message', p1)).toEqual({ allowed: false, status: 403, error: 'Your role on this project does not let you write in it.' });
    expect(authorize(member(), 'see-secrets', p1)).toEqual({ allowed: false, status: 403, error: 'Your role on this project does not let you see its secrets.' });
    expect(authorize(member({ as: 'builder' }), 'approve-designs', p1)).toEqual({ allowed: false, status: 403, error: 'Your role on this project does not let you approve its designs.' });
  });

  it('reads the role from the project at each decision, so editing a role changes what its holders may do at once', () => {
    const narrowed = project('p1', 'owner', [{ ...COLLABORATOR_ROLE, actions: ['message'] }]);
    expect(allowed(member(), 'work', p1)).toBe(true);
    expect(allowed(member(), 'work', narrowed)).toBe(false);
    expect(allowed(member(), 'see', narrowed)).toBe(true);
  });

  it('gives a member who names no role the role marked default, and only the project itself when none is', () => {
    const builderDefault = project('p1', 'owner', [{ ...COLLABORATOR_ROLE, default: undefined }, { ...builder, default: true }]);
    expect(allowed(member(), 'build', builderDefault)).toBe(true);
    const noDefault = project('p1', 'owner', [{ ...COLLABORATOR_ROLE, default: undefined }]);
    expect(projectActionsOf(member(), noDefault)).toEqual(['see']);
  });

  it('lists what a person may do on a project, the browser\'s answer, from the same decisions', () => {
    for (const who of [person('owner'), member(), member({ as: 'builder', plus: ['see-env'], minus: ['promote'] }), person('stranger')]) {
      expect(projectActionsOf(who, p1), who.id).toEqual(PROJECT_ACTIONS.filter((action) => allowed(who, action, p1)));
    }
    expect(projectActionsOf(member({ as: 'builder', plus: ['see-env'], minus: ['promote'] }), p1).sort()).toEqual(['ask', 'build', 'message', 'see', 'see-builds', 'see-env', 'work']);
  });
});

describe('what the session says a person may do', () => {
  const on = (role: 'root' | 'instance', roles: ('operator')[] = []) =>
    principalOf({ id: 'me', roles }, { role, instanceOwnerId: role === 'instance' ? 'me' : undefined });

  it('gives an instance\'s owner its settings and the operator\'s powers there, but no accounts to manage', () => {
    expect(sessionPermissions(on('instance'), { holdsAccounts: false, instanceOwnerId: 'me' })).toEqual({
      administer: true, 'manage-accounts': false, 'see-all-work': true, 'open-platform-namespaces': true, 'change-instance-settings': true, 'manage-people': true, 'manage-own-account': false, 'set-up-again': true, use: true,
    });
  });

  it('tells a collaborator they use this Koala only through the projects they are on', () => {
    const collaborator = person('cy', [{ role: 'collaborator', project: 'p1' }]);
    expect(sessionPermissions(collaborator, { holdsAccounts: false, instanceOwnerId: 'me' }).use).toBe(false);
  });

  it('lets root\'s operator manage accounts and anyone remove their own account where accounts are held', () => {
    expect(sessionPermissions(on('root', ['operator']), { holdsAccounts: true, instanceOwnerId: undefined })['manage-accounts']).toBe(true);
    expect(sessionPermissions(on('root'), { holdsAccounts: true, instanceOwnerId: undefined })).toEqual({
      administer: false, 'manage-accounts': false, 'see-all-work': false, 'open-platform-namespaces': false, 'change-instance-settings': false, 'manage-people': false, 'manage-own-account': true, 'set-up-again': false, use: false,
    });
  });

  it('names the projects a collaborator is on, and none for the owner, who reaches them all', () => {
    const collaborator = person('cy', [{ role: 'collaborator', project: 'p1' }, { role: 'collaborator', project: 'p2' }]);
    expect(sessionView({ id: 'cy', email: 'cy@example.com' }, collaborator, { holdsAccounts: false, instanceOwnerId: 'me' }).projects).toEqual([{ id: 'p1', role: 'collaborator' }, { id: 'p2', role: 'collaborator' }]);
    expect(sessionView({ id: 'me', email: 'me@example.com' }, on('instance'), { holdsAccounts: false, instanceOwnerId: 'me' }).projects).toEqual([]);
  });
});

describe('a refusal on the span that is running', () => {
  it('notes the action, the resource kind and the principal\'s claim kinds, skipping the permission code itself, naming nobody', () => {
    vi.mocked(noteOnSpan).mockClear();
    expect(allowed(person('someone'), 'deploy-to', clusterResource({ id: 'c1', ownerId: 'owner' }))).toBe(false);
    expect(noteOnSpan).toHaveBeenCalledWith('koala.refused', { 'koala.action': 'deploy-to', 'koala.resource': 'cluster', 'koala.claims': 'person', 'koala.status': 404 }, expect.any(RegExp));
    const besides = vi.mocked(noteOnSpan).mock.calls[0]![2]!;
    expect(besides.test('apps/backend/src/platform/lib/permissions.ts')).toBe(true);
    expect(besides.test('apps/backend/src/infrastructure/services/ClusterService.ts')).toBe(false);
    expect(JSON.stringify(vi.mocked(noteOnSpan).mock.calls)).not.toMatch(/someone|owner|c1/);
    vi.mocked(noteOnSpan).mockClear();
    expect(allowed(person('owner'), 'deploy-to', clusterResource({ id: 'c1', ownerId: 'owner' }))).toBe(true);
    expect(noteOnSpan).not.toHaveBeenCalled();
  });
});
