import type { ProjectVisit } from './visits.js';
import { grantable,GRANTABLE_PROJECT_ACTIONS, narrows, projectResource, sharedActions, type ProjectRole, type ProjectShare } from '../../platform/lib/permissions.js';

export interface RoleHolder {
  email: string;
  as?: string | undefined;
}

const ROLE_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const listed = (items: readonly string[]): string =>
  (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

const GRANTABLE_SAID = `a role holds only ${listed(GRANTABLE_PROJECT_ACTIONS)}; seeing the project comes with every role, and only its owner changes it or invites people.`;

const roleProblem = (value: unknown): { role: ProjectRole } | { problem: string } => {
  const raw = (value ?? {}) as { id?: unknown; name?: unknown; actions?: unknown; default?: unknown };
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) return { problem: 'Each role needs a name.' };
  if (typeof raw.id !== 'string' || !ROLE_ID.test(raw.id)) return { problem: `A role's id is lowercase letters, digits and dashes: "${String(raw.id)}" is not.` };
  if (!Array.isArray(raw.actions)) return { problem: `${name} needs the list of what it may do.` };
  const sent: readonly unknown[] = raw.actions;
  const outside = sent.find((action) => !grantable(action));
  if (outside !== undefined) return { problem: `${name} may not hold ${String(outside)}: ${GRANTABLE_SAID}` };
  const actions = GRANTABLE_PROJECT_ACTIONS.filter((action) => sent.includes(action));
  return { role: { id: raw.id, name, actions, ...(raw.default === true ? { default: true as const } : {}) } };
};

export function rolesFrom(value: unknown): { value: ProjectRole[] } | { problem: string } {
  if (!Array.isArray(value)) return { problem: 'Send the project\'s roles as a list.' };
  if (value.length === 0) return { problem: 'A project keeps at least one role.' };
  const roles: ProjectRole[] = [];
  for (const raw of value) {
    const made = roleProblem(raw);
    if ('problem' in made) return made;
    const same = roles.find((role) => role.id === made.role.id);
    if (same) return { problem: `Two roles are both called ${same.id}; each role needs its own id.` };
    const named = roles.find((role) => role.name.toLowerCase() === made.role.name.toLowerCase());
    if (named) return { problem: `Two roles are both named "${made.role.name}"; each role needs its own name.` };
    roles.push(made.role);
  }
  if (roles.filter((role) => role.default).length !== 1) return { problem: 'One role is the default, the one people get when they join.' };
  return { value: roles };
}

export const holdersOf = (role: ProjectRole, roles: readonly ProjectRole[], people: readonly RoleHolder[]): string[] =>
  people.filter((person) => (person.as === undefined ? roles.find((held) => held.default)?.id === role.id : person.as === role.id)).map((person) => person.email);

export const removedRoles = (before: readonly ProjectRole[], after: readonly ProjectRole[]): ProjectRole[] =>
  before.filter((role) => !after.some((kept) => kept.id === role.id));

export type Holder = { personId: string } & RoleHolder & ProjectShare;

export const SHARE_SAID = `A person's own additions and removals are from ${listed(GRANTABLE_PROJECT_ACTIONS)}.`;

const sameActions = (one: ProjectRole, other: ProjectRole): boolean =>
  one.actions.length === other.actions.length && one.actions.every((action) => other.actions.includes(action));

export const rolesMoveAnyone = (before: readonly ProjectRole[], after: readonly ProjectRole[]): boolean =>
  before.find((role) => role.default)?.id !== after.find((role) => role.default)?.id
  || before.some((role) => {
    const kept = after.find((held) => held.id === role.id);
    return !kept || !sameActions(role, kept);
  });

export function movedBy(projectId: string, before: readonly ProjectRole[], after: readonly ProjectRole[], people: readonly Holder[]): { narrowed: string[]; changed: string[] } {
  const was = projectResource({ id: projectId, roles: before });
  const now = projectResource({ id: projectId, roles: after });
  const narrowed: string[] = [];
  const changed: string[] = [];
  for (const person of people) {
    const had = sharedActions(was, person);
    const has = sharedActions(now, person);
    if (narrows(had, has)) narrowed.push(person.personId);
    if (narrows(had, has) || narrows(has, had)) changed.push(person.personId);
  }
  return { narrowed, changed };
}

export interface PersonPresence {
  here?: true | undefined;
  lastHereAt?: string | undefined;
}

export interface ProjectMembers {
  owner: { personId: string; email: string } & PersonPresence;
  members: ({ personId: string; email: string; joinedAt: string; role?: string | undefined } & PersonPresence)[];
}

export interface Attendance {
  here: ReadonlySet<string>;
  visits: readonly Pick<ProjectVisit, 'ownerId' | 'lastAt'>[];
}

export function membersView(owner: { personId: string; email: string }, roles: readonly ProjectRole[], people: readonly (Holder & { joinedAt: string })[], { here, visits }: Attendance): ProjectMembers {
  const presenceOf = (personId: string): PersonPresence => {
    if (here.has(personId)) return { here: true };
    const visit = visits.find((held) => held.ownerId === personId);
    return visit ? { lastHereAt: visit.lastAt } : {};
  };
  return {
    owner: { ...owner, ...presenceOf(owner.personId) },
    members: people.map((person) => {
      const role = person.as === undefined ? roles.find((held) => held.default) : roles.find((held) => held.id === person.as);
      return { personId: person.personId, email: person.email, joinedAt: person.joinedAt, ...(role ? { role: role.name } : {}), ...presenceOf(person.personId) };
    }),
  };
}

export function invitedRoleProblem(before: readonly ProjectRole[], after: readonly ProjectRole[], invites: readonly RoleHolder[]): string | undefined {
  for (const role of removedRoles(before, after)) {
    const invited = invites.filter((invite) => invite.as === role.id).map((invite) => invite.email);
    if (invited.length) return `${listed(invited)} ${invited.length === 1 ? 'is' : 'are'} invited as ${role.name}; withdraw the invite before removing it.`;
  }
  return undefined;
}

export function heldRoleProblem(before: readonly ProjectRole[], after: readonly ProjectRole[], people: readonly RoleHolder[]): string | undefined {
  for (const role of removedRoles(before, after)) {
    const holders = holdersOf(role, before, people);
    if (holders.length) return `${role.name} is held by ${listed(holders)}; give them another role before removing it.`;
  }
  return undefined;
}
