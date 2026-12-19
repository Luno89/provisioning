import { describe, expect, it, vi } from 'vitest';
import { noteOnSpan } from '@koala/engine-core/telemetry';

vi.mock('@koala/engine-core/telemetry', async (actual) => ({ ...(await actual<object>()), noteOnSpan: vi.fn() }));
import {
  PERMISSIONS, allowed, authorize, claimsOf, clusterResource, principalOf,
  type Principal, type Resource, sessionPermissions, sessionView,
} from './permissions.js';

const person = (id: string, extra: Principal['claims'] = []): Principal => ({ kind: 'person', id, claims: [{ role: 'person' }, ...extra] });
const operator = person('op', [{ role: 'operator' }]);
const instanceOwner = person('owner', [{ role: 'operator' }, { role: 'instance-owner' }]);
const someone = person('someone');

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
      { kind: 'project', ownerId: 'someone' },
      { kind: 'record', noun: 'conversation', ownerId: 'someone' },
      { kind: 'koala', ownerId: 'someone' },
    ];
    for (const resource of owned) {
      for (const action of Object.keys(PERMISSIONS[resource.kind]) as never[]) {
        expect(allowed(someone, action, resource), `${resource.kind} ${action}`).toBe(true);
        expect(authorize(person('other'), action, resource), `${resource.kind} ${action}`).toMatchObject({ allowed: false, status: (resource.kind === 'project' && !['see', 'message', 'ask'].includes(action)) || (resource.kind === 'deployment' && action === 'run') ? 403 : 404 });
        expect(allowed(operator, action, resource), `${resource.kind} ${action}`).toBe(false);
      }
    }
  });

  it('lets a collaborator see the project they are on and nothing else of it, and nothing of another project or the Koala', () => {
    const collaborator = person('cy', [{ role: 'collaborator', project: 'p1' }]);
    const theirs = { kind: 'project', id: 'p1', ownerId: 'owner' } as const;
    expect(allowed(collaborator, 'see', theirs)).toBe(true);
    expect(allowed(instanceOwner, 'see', theirs)).toBe(true);
    for (const action of ['propose', 'change', 'invite', 'build', 'promote', 'see-secrets', 'see-env'] as const) {
      expect(authorize(collaborator, action, theirs), action).toMatchObject({ allowed: false, status: 403 });
      expect(allowed(instanceOwner, action, theirs), action).toBe(true);
    }
    expect(authorize(collaborator, 'invite', theirs)).toEqual({ allowed: false, status: 403, error: 'Only the owner invites people to this project.' });
    expect(authorize(collaborator, 'see', { kind: 'project', id: 'p2', ownerId: 'owner' })).toMatchObject({ allowed: false, status: 404 });
    expect(allowed(collaborator, 'see', { kind: 'project', ownerId: 'owner' })).toBe(false);
    expect(authorize(person('stranger'), 'see', theirs)).toMatchObject({ allowed: false, status: 404 });
    expect(authorize(collaborator, 'use', { kind: 'install' })).toEqual({ allowed: false, status: 403, error: 'Only the owner of this Koala uses it beyond the projects they share.' });
  });

  it('lets the owner and a collaborator on the project write in it and ask Koala there, and no one else', () => {
    const theirs = { kind: 'project', id: 'p1', ownerId: 'owner' } as const;
    for (const action of ['message', 'ask'] as const) {
      expect(allowed(person('cy', [{ role: 'collaborator', project: 'p1' }]), action, theirs), action).toBe(true);
      expect(allowed(instanceOwner, action, theirs), action).toBe(true);
      expect(authorize(person('cy', [{ role: 'collaborator', project: 'p2' }]), action, theirs), action).toMatchObject({ allowed: false, status: 404 });
      expect(authorize(person('stranger'), action, theirs), action).toMatchObject({ allowed: false, status: 404 });
    }
  });

  it('gives a record with no owner to nobody', () => {
    expect(allowed(operator, 'see', { kind: 'project' })).toBe(false);
    expect(allowed(someone, 'see', { kind: 'project', ownerId: '' })).toBe(false);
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

describe('what the session says a person may do', () => {
  const on = (role: 'root' | 'instance', roles: ('operator')[] = []) =>
    principalOf({ id: 'me', roles }, { role, instanceOwnerId: role === 'instance' ? 'me' : undefined });

  it('gives an instance\'s owner its settings and the operator\'s powers there, but no accounts to manage', () => {
    expect(sessionPermissions(on('instance'), { holdsAccounts: false, instanceOwnerId: 'me' })).toEqual({
      administer: true, 'manage-accounts': false, 'see-all-work': true, 'open-platform-namespaces': true, 'change-instance-settings': true, 'manage-own-account': false, 'set-up-again': true, use: true,
    });
  });

  it('tells a collaborator they use this Koala only through the projects they are on', () => {
    const collaborator = person('cy', [{ role: 'collaborator', project: 'p1' }]);
    expect(sessionPermissions(collaborator, { holdsAccounts: false, instanceOwnerId: 'me' }).use).toBe(false);
  });

  it('lets root\'s operator manage accounts and anyone remove their own account where accounts are held', () => {
    expect(sessionPermissions(on('root', ['operator']), { holdsAccounts: true, instanceOwnerId: undefined })['manage-accounts']).toBe(true);
    expect(sessionPermissions(on('root'), { holdsAccounts: true, instanceOwnerId: undefined })).toEqual({
      administer: false, 'manage-accounts': false, 'see-all-work': false, 'open-platform-namespaces': false, 'change-instance-settings': false, 'manage-own-account': true, 'set-up-again': false, use: false,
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
