import type { PlatformRole } from './platform-role.js';
import type { PlatformGrant, UserMetadata } from './types.js';
import { noteOnSpan } from '@koala/engine-core/telemetry';

export type Claim =
  | { role: 'person' }
  | { role: 'operator' }
  | { role: 'instance-owner' }
  | { role: 'space-of'; person: string }
  | ({ role: 'collaborator'; project: string } & ProjectShare)
  | { role: 'app'; app: string; as: string };

export interface ProjectShare {
  as?: string | undefined;
  plus?: readonly GrantableAction[] | undefined;
  minus?: readonly GrantableAction[] | undefined;
}

export const SHARE_FIELDS = ['as', 'plus', 'minus'] as const;

const grantableList = (value: unknown): value is GrantableAction[] | undefined =>
  value === undefined || (Array.isArray(value) && value.every(grantable));

export const shareFrom = (value: { as?: unknown; plus?: unknown; minus?: unknown }): ProjectShare | undefined => {
  const { as, plus, minus } = value;
  if ((as !== undefined && typeof as !== 'string') || !grantableList(plus) || !grantableList(minus)) return undefined;
  return shareKept({ as, plus, minus });
};

export const shareKept = (share: ProjectShare): ProjectShare => ({
  ...(share.as ? { as: share.as } : {}),
  ...(share.plus?.length ? { plus: [...share.plus] } : {}),
  ...(share.minus?.length ? { minus: [...share.minus] } : {}),
});

export const appRoleOf = (share: { id: string; to: { kind: string }; as?: string | undefined }): string => {
  if (share.to.kind !== 'app' || share.as === undefined) throw new Error(`the share ${share.id} names no role on an app`);
  return share.as;
};

export interface Principal {
  kind: 'person';
  id: string;
  claims: readonly Claim[];
}

export interface LiveToken {
  id: string;
  at: number;
  until: number;
}

export type RefusedToken = { refused: string } | { forbidden: string };

export type BearerSignIn = { user: UserMetadata; principal: Principal; live?: LiveToken | undefined } | RefusedToken;

export interface ClaimSettings {
  role: PlatformRole;
  instanceOwnerId?: string | undefined;
}

export interface ClaimedUser { id: string; roles?: readonly PlatformGrant[] | undefined; space?: { person: string } | undefined }

export function claimsOf(user: ClaimedUser, settings: ClaimSettings): Claim[] {
  const claims: Claim[] = [{ role: 'person' }];
  if (user.space?.person) return [...claims, { role: 'space-of', person: user.space.person }];
  if (settings.role === 'instance') {
    if (settings.instanceOwnerId !== undefined && user.id === settings.instanceOwnerId) claims.push({ role: 'operator' }, { role: 'instance-owner' });
  } else if (settings.role === 'root' && (user.roles ?? []).includes('operator')) {
    claims.push({ role: 'operator' });
  }
  return claims;
}

export const principalOf = (user: ClaimedUser, settings: ClaimSettings): Principal =>
  ({ kind: 'person', id: user.id, claims: claimsOf(user, settings) });

export const asPerson = (id: string): Principal => ({ kind: 'person', id, claims: [{ role: 'person' }] });

export const holds = (principal: Principal, role: 'operator' | 'instance-owner'): boolean =>
  principal.claims.some((claim) => claim.role === role);

export const operatorsAmong = <T extends ClaimedUser & { space?: unknown }>(users: readonly T[], settings: ClaimSettings): T[] =>
  users.filter((user) => !user.space && holds(principalOf(user, settings), 'operator'));

export const PROJECT_ACTIONS = ['see', 'message', 'ask', 'propose', 'work', 'see-builds', 'approve-designs', 'build', 'promote', 'see-secrets', 'see-env', 'change', 'invite'] as const;

export type ProjectAction = typeof PROJECT_ACTIONS[number];

export const PROJECT_ASKS = {
  readFiles: 'see',
  changeFiles: 'change',
  readBoard: 'see',
  workBoard: 'work',
  readBuilds: 'see-builds',
  readLiveChanges: 'change',
  adoptLiveChanges: 'propose',
} as const satisfies Record<string, ProjectAction>;

const HELD_BY_EVERY_MEMBER ='see' satisfies ProjectAction;

const OWNERS_ALONE = ['change', 'invite'] as const satisfies readonly ProjectAction[];

export type GrantableAction = Exclude<ProjectAction, typeof HELD_BY_EVERY_MEMBER | typeof OWNERS_ALONE[number]>;

export const grantable = (action: unknown): action is GrantableAction =>
  PROJECT_ACTIONS.includes(action as ProjectAction) && action !== HELD_BY_EVERY_MEMBER && !(OWNERS_ALONE as readonly unknown[]).includes(action);

export const GRANTABLE_PROJECT_ACTIONS: readonly GrantableAction[] = PROJECT_ACTIONS.filter(grantable);

export interface ProjectRole {
  id: string;
  name: string;
  actions: readonly GrantableAction[];
  default?: true | undefined;
}

export const COLLABORATOR_ROLE: ProjectRole = { id: 'collaborator', name: 'Collaborator', actions: ['message', 'ask', 'work', 'see-builds', 'approve-designs'], default: true };

export interface Actions {
  install: 'administer' | 'manage-accounts' | 'see-all-work' | 'use-operator-credentials' | 'open-platform-namespaces' | 'see-platform-dependencies' | 'set-up-again' | 'use';
  'instance-settings': 'change' | 'manage-people' | 'see-sign-ins';
  koala: 'set-up-again';
  account: 'remove' | 'see-sessions' | 'see-security-events';
  cluster: 'see' | 'deploy-to' | 'see-everything' | 'change' | 'delete';
  deployment: 'see' | 'change' | 'use' | 'run';
  machine: 'see' | 'change';
  project: ProjectAction;
  record: 'see' | 'change';
  workflow: 'see' | 'cancel';
  'model-parsers': 'read' | 'refresh';
  'dependency-states': 'hear';
}

export type ResourceKind = keyof Actions;

export interface ProjectResource {
  kind: 'project';
  id: string;
  ownerId: string | undefined;
  roles: readonly ProjectRole[];
}

export const projectResource = (project: { id: string; ownerId?: string | undefined; roles: readonly ProjectRole[] }): ProjectResource =>
  ({ kind: 'project', id: project.id, ownerId: project.ownerId, roles: project.roles });

export const rolesOn = (project: { roles: readonly ProjectRole[] }): readonly ProjectRole[] => project.roles;

export type Resource =
  | { kind: 'install'; ownerId?: string | undefined }
  | { kind: 'instance-settings' }
  | { kind: 'koala'; ownerId: string | undefined }
  | { kind: 'account'; id: string }
  | { kind: 'cluster'; id: string; ownerId?: string | undefined }
  | { kind: 'deployment'; id?: string | undefined; ownerId?: string | undefined }
  | { kind: 'machine'; ownerId?: string | undefined }
  | ProjectResource
  | { kind: 'record'; noun: string; ownerId?: string | undefined }
  | { kind: 'workflow'; owner?: string | undefined }
  | { kind: 'model-parsers' }
  | { kind: 'dependency-states' };

type Who = 'nobody' | 'person' | 'operator' | 'instance-owner' | 'owner' | 'owners-space' | 'self' | 'member' | 'app-holder';

interface Rule {
  who: readonly Who[];
  hidden: boolean;
  said: string;
}

const OPERATOR = (said: string): Rule => ({ who: ['operator'], hidden: false, said });
const OWN = (said: string): Rule => ({ who: ['owner'], hidden: true, said });
const MEMBER = (said: string): Rule => ({ who: ['owner', 'member'], hidden: true, said });

export const PERMISSIONS: { readonly [K in ResourceKind]: { readonly [A in Actions[K]]: Rule } } = {
  install: {
    administer: OPERATOR('Only the operator of this server can do that.'),
    'manage-accounts': OPERATOR('Only the operator of this server manages accounts.'),
    'see-all-work': OPERATOR('Only the operator of this server sees everyone\'s work.'),
    'use-operator-credentials': OPERATOR('Only the operator of this server uses its own cloud credentials.'),
    'open-platform-namespaces': OPERATOR('Only the operator of this server can open the platform\'s own namespaces.'),
    'see-platform-dependencies': { who: ['operator', 'instance-owner'], hidden: false, said: 'Only whoever runs this Koala sees whether the services it depends on answer.' },
    'set-up-again': { who: ['operator', 'instance-owner'], hidden: false, said: 'Only whoever runs this Koala sets it up again.' },
    use: { who: ['operator', 'instance-owner', 'owners-space'], hidden: false, said: 'Only the owner of this Koala uses it beyond the projects they share.' },
  },
  'instance-settings': {
    change: { who: ['instance-owner'], hidden: false, said: 'Only the owner of this instance changes its settings.' },
    'manage-people': { who: ['instance-owner'], hidden: false, said: 'Only the owner of this Koala manages the people on it.' },
    'see-sign-ins': { who: ['instance-owner'], hidden: true, said: 'Not found' },
  },
  koala: {
    'set-up-again': OWN('Koala not found'),
  },
  account: {
    remove: { who: ['self', 'operator'], hidden: false, said: 'Only an admin can remove someone else\'s account' },
    'see-sessions': { who: ['self'], hidden: true, said: 'Not found' },
    'see-security-events': { who: ['self'], hidden: true, said: 'Not found' },
  },
  cluster: {
    see: { who: ['owner', 'owners-space'], hidden: true, said: 'Cluster not found' },
    'deploy-to': { who: ['owner', 'owners-space'], hidden: true, said: 'Cluster not found' },
    'see-everything': OWN('Cluster not found'),
    change: OWN('Cluster not found'),
    delete: OWN('Cluster not found'),
  },
  deployment: {
    see: OWN('Deployment not found'),
    change: OWN('Deployment not found'),
    use: { who: ['owner', 'app-holder'], hidden: true, said: 'Deployment not found' },
    run: { who: ['owner'], hidden: false, said: 'Only the owner can deploy, resize, change or remove this app.' },
  },
  machine: {
    see: OWN('no such machine'),
    change: OWN('no such machine'),
  },
  project: {
    see: MEMBER('Project not found'),
    message: MEMBER('Your role on this project does not let you write in it.'),
    ask: MEMBER('Your role on this project does not let you ask Koala in it.'),
    propose: MEMBER('Your role on this project does not let you propose changes to it.'),
    work: MEMBER('Your role on this project does not let you work on its board and plans.'),
    'see-builds': MEMBER('Your role on this project does not let you see its builds and what is live.'),
    'approve-designs': MEMBER('Your role on this project does not let you approve its designs.'),
    build: MEMBER('Your role on this project does not let you build it.'),
    promote: MEMBER('Your role on this project does not let you put its builds live.'),
    'see-secrets': MEMBER('Your role on this project does not let you see its secrets.'),
    'see-env': MEMBER('Your role on this project does not let you see its environment.'),
    change: OWN('Only the owner can change this project.'),
    invite: OWN('Only the owner invites people to this project.'),
  },
  record: {
    see: OWN('Not found'),
    change: OWN('Not found'),
  },
  workflow: {
    see: { who: ['owner', 'operator'], hidden: true, said: 'Workflow not found' },
    cancel: { who: ['owner', 'operator'], hidden: true, said: 'Workflow not found' },
  },
  'model-parsers': {
    read: { who: ['person'], hidden: false, said: 'Sign in to look up tool call parsers.' },
    refresh: { who: ['person'], hidden: false, said: 'Sign in to refresh tool call parsers.' },
  },
  'dependency-states': {
    hear: { who: ['person'], hidden: false, said: 'Sign in to hear whether the services this Koala depends on answer again.' },
  },
};

export type Decision = { allowed: true } | { allowed: false; status: 403 | 404; error: string };

const ownerOf = (resource: Resource): string | undefined => {
  switch (resource.kind) {
    case 'install':
    case 'cluster':
    case 'koala':
    case 'deployment':
    case 'machine':
    case 'project':
    case 'record':
      return resource.ownerId;
    case 'workflow':
      return resource.owner;
    default:
      return undefined;
  }
};

const membershipOn = (principal: Principal, project: ProjectResource) =>
  principal.claims.find((claim): claim is Extract<Claim, { role: 'collaborator' }> => claim.role === 'collaborator' && claim.project === project.id);

function memberHolds(principal: Principal, project: ProjectResource, action: ProjectAction): boolean {
  const membership = membershipOn(principal, project);
  if (!membership) return false;
  if (action === HELD_BY_EVERY_MEMBER) return true;
  if (!grantable(action) || membership.minus?.includes(action)) return false;
  if (membership.plus?.includes(action)) return true;
  const role = membership.as === undefined ? project.roles.find((held) => held.default) : project.roles.find((held) => held.id === membership.as);
  return role?.actions.includes(action) ?? false;
}

function satisfies(principal: Principal, who: Who, resource: Resource, action: string): boolean {
  if (who === 'nobody') return false;
  if (who === 'person') return principal.claims.some((claim) => claim.role === 'person');
  if (who === 'operator') return holds(principal, 'operator');
  if (who === 'instance-owner') return holds(principal, 'instance-owner');
  if (who === 'self') return resource.kind === 'account' && resource.id === principal.id;
  if (who === 'owner') {
    const owner = ownerOf(resource);
    return owner !== undefined && owner !== '' && owner === principal.id;
  }
  if (who === 'member') return resource.kind === 'project' && memberHolds(principal, resource, action as ProjectAction);
  if (who === 'app-holder') return resource.kind === 'deployment' && resource.id !== undefined && principal.claims.some((claim) => claim.role === 'app' && claim.app === resource.id);
  if (who === 'owners-space') {
    const owner = ownerOf(resource);
    return owner !== undefined && owner !== '' && principal.claims.some((claim) => claim.role === 'space-of' && claim.person === owner);
  }
  return false;
}

export function ruleFor<K extends ResourceKind>(kind: K, action: Actions[K]): Rule {
  return (PERMISSIONS[kind] as Record<string, Rule>)[action as string]!;
}

const DECIDING_CODE = /platform\/(lib\/permissions|middleware\/auth)\.ts$/;

export function authorize<R extends Resource>(principal: Principal, action: Actions[R['kind']], resource: R): Decision {
  const rule = ruleFor(resource.kind, action);
  if (rule.who.some((who) => satisfies(principal, who, resource, String(action)))) return { allowed: true };
  const refusal = refusalOf(rule, principal, resource);
  noteOnSpan('koala.refused', { 'koala.action': String(action), 'koala.resource': resource.kind, 'koala.claims': [...new Set(principal.claims.map((claim) => claim.role))].join(','), 'koala.status': refusal.status }, DECIDING_CODE);
  return refusal;
}

function refusalOf(rule: Rule, principal: Principal, resource: Resource): Extract<Decision, { allowed: false }> {
  if (resource.kind !== 'project') return { allowed: false, status: rule.hidden ? 404 : 403, error: rule.said };
  return membershipOn(principal, resource) ? { allowed: false, status: 403, error: rule.said } : { allowed: false, status: 404, error: PROJECT_NOT_FOUND };
}

const PROJECT_NOT_FOUND = 'Project not found';

export const allowed = <R extends Resource>(principal: Principal, action: Actions[R['kind']], resource: R): boolean =>
  authorize(principal, action, resource).allowed;

export const projectActionsOf = (principal: Principal, project: ProjectResource): ProjectAction[] =>
  PROJECT_ACTIONS.filter((action) => allowed(principal, action, project));

export const sharedActions = (project: ProjectResource, share: ProjectShare): ProjectAction[] =>
  projectActionsOf({ kind: 'person', id: `on:${project.id}`, claims: [{ role: 'person' }, { role: 'collaborator', project: project.id, ...shareKept(share) }] }, project);

export const narrows = (before: readonly ProjectAction[], after: readonly ProjectAction[]): boolean => before.some((action) => !after.includes(action));

export const clusterResource =(cluster: { id: string; ownerId?: string | undefined }): Resource =>
  ({ kind: 'cluster', id: cluster.id, ownerId: cluster.ownerId });

export const SESSION_PERMISSIONS = ['administer', 'manage-accounts', 'see-all-work', 'open-platform-namespaces', 'change-instance-settings', 'manage-people', 'manage-own-account', 'set-up-again', 'use'] as const;

export type SessionPermission = typeof SESSION_PERMISSIONS[number];

export interface SessionPlace {
  holdsAccounts: boolean;
  instanceOwnerId: string | undefined;
}

export function sessionPermissions(principal: Principal, place: SessionPlace): Record<SessionPermission, boolean> {
  const install = { kind: 'install' } as const;
  return {
    administer: allowed(principal, 'administer', install),
    'manage-accounts': place.holdsAccounts && allowed(principal, 'manage-accounts', install),
    'see-all-work': allowed(principal, 'see-all-work', install),
    'open-platform-namespaces': allowed(principal, 'open-platform-namespaces', install),
    'change-instance-settings': allowed(principal, 'change', { kind: 'instance-settings' }),
    'manage-people': allowed(principal, 'manage-people', { kind: 'instance-settings' }),
    'manage-own-account': place.holdsAccounts && allowed(principal, 'remove', { kind: 'account', id: principal.id }),
    'set-up-again': allowed(principal, 'set-up-again', install),
    use: allowed(principal, 'use', { kind: 'install', ownerId: place.instanceOwnerId }),
  };
}

export interface SessionProject {
  id: string;
  role: 'collaborator';
}

export interface SessionView {
  id: string;
  email: string;
  claims: readonly Claim[];
  permissions: Record<SessionPermission, boolean>;
  projects: SessionProject[];
}

export const collaboratingOn = (principal: Principal): string[] =>
  principal.claims.flatMap((claim) => (claim.role === 'collaborator' ? [claim.project] : []));

export const sessionView = (user: { id: string; email: string }, principal: Principal, place: SessionPlace): SessionView =>
  ({ id: user.id, email: user.email, claims: principal.claims, permissions: sessionPermissions(principal, place), projects: collaboratingOn(principal).map((id) => ({ id, role: 'collaborator' as const })) });
