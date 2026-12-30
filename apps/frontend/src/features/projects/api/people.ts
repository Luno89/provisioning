import { api } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `ProjectPeopleView` and `InviteSent` in apps/backend/src/accounts/lib/project-people.ts and
 * apps/backend/src/accounts/services/People.ts, and `PROJECT_PEOPLE_CHANGED` in
 * apps/backend/src/instances/lib/instance-watch.ts; people.integration.test.ts holds them equal.
 */
export interface PeopleOnProject {
  members: ({ personId: string; email: string; joinedAt: string } & ProjectShare)[]
  invites: { id: string; email: string; createdAt: string; expiresAt: string; as?: string }[]
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `ProjectMembers` in apps/backend/src/projects/lib/project-roles.ts, which GET /api/projects/:id/members
 * answers to anyone on the project; people.integration.test.ts holds them equal.
 */
export interface PersonPresence {
  here?: true
  lastHereAt?: string
}

export interface ProjectMembers {
  owner: { personId: string; email: string } & PersonPresence
  members: ({ personId: string; email: string; joinedAt: string; role?: string } & PersonPresence)[]
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `KoalaPeopleView` in apps/backend/src/accounts/lib/project-people.ts, which GET /api/koala-people
 * answers, and `AppRoleHeld` in apps/backend/src/accounts/services/People.ts; koala-people.integration.test.ts holds
 * them equal.
 */
export type AppOfPerson = { app: string; name: string; as: string } & ({ projectId: string } | { joinedAt: string })

export type KoalaInvite = PeopleOnProject['invites'][number] & ({ projectId: string; projectName: string } | { app: string; appName: string; as: string })

export interface ShareableApp {
  app: string
  name: string
  projectId?: string
  normal: string
  admin: string
  choices: string[]
}

export interface KoalaPeopleList {
  people: {
    personId: string
    email: string
    projects: ({ projectId: string; name: string; joinedAt: string } & ProjectShare)[]
    apps: AppOfPerson[]
  }[]
  invites: KoalaInvite[]
  apps: ShareableApp[]
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `CollaboratorSignIn` and `CollaboratorSignInsShown` in apps/backend/src/accounts/services/SecurityEvents.ts,
 * which GET /api/koala-people/sign-ins answers; koala-people.integration.test.ts holds them equal.
 */
export interface CollaboratorSignIn {
  id: string
  person: string
  at: string
  address?: string
  device?: string
  app?: string
  newBrowser?: boolean
  noLongerHere?: boolean
}

export interface CollaboratorSignInsShown {
  signIns: CollaboratorSignIn[]
  older?: string
}

export interface AppRoleHeld {
  app: string
  name: string
  as: string
  joinedAt: string
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `GRANTABLE_PROJECT_ACTIONS`, `ProjectRole` and `ProjectShare` in apps/backend/src/platform/lib/permissions.ts;
 * people.integration.test.ts holds them equal.
 */
export const GRANTABLE_PROJECT_ACTIONS = ['message', 'ask', 'propose', 'work', 'see-builds', 'approve-designs', 'build', 'promote', 'see-secrets', 'see-env'] as const

export type GrantableAction = typeof GRANTABLE_PROJECT_ACTIONS[number]

export interface ProjectRole {
  id: string
  name: string
  actions: GrantableAction[]
  default?: true
}

export interface ProjectShare {
  as?: string
  plus?: GrantableAction[]
  minus?: GrantableAction[]
}

export interface InviteSent {
  invite: PeopleOnProject['invites'][number]
  link: string
  emailed: boolean
  why?: string
}

export const PROJECT_PEOPLE_CHANGED = 'project-people:changed'

export const peopleKeys = {
  of: (projectId: string) => ['project-people', projectId] as const,
  roles: (projectId: string) => ['project-roles', projectId] as const,
  members: (projectId: string) => ['project-members', projectId] as const,
  everyone: () => ['koala-people'] as const,
  signIns: () => ['koala-sign-ins'] as const,
}

export const listKoalaPeople = (): Promise<KoalaPeopleList> =>
  api.get<KoalaPeopleList>('/koala-people').then((r) => r.data)

export const listCollaboratorSignIns = (before?: string): Promise<CollaboratorSignInsShown> =>
  api.get<CollaboratorSignInsShown>('/koala-people/sign-ins', { params: before ? { before } : {} }).then((r) => r.data)

export const removeFromKoala =(personId: string): Promise<void> =>
  api.delete(apiPath`/koala-people/${personId}`).then(() => undefined)

export const shareApp = (app: string, email: string, as?: string): Promise<InviteSent> =>
  api.post<InviteSent>(apiPath`/koala-people/apps/${app}`, { email, ...(as ? { as } : {}) }).then((r) => r.data)

export const setAppRole = (app: string, personId: string, as: string): Promise<AppRoleHeld> =>
  api.put<AppRoleHeld>(apiPath`/koala-people/apps/${app}/${personId}`, { as }).then((r) => r.data)

export const removeFromApp = (app: string, personId: string): Promise<void> =>
  api.delete(apiPath`/koala-people/apps/${app}/${personId}`).then(() => undefined)

export const withdrawAppInvite = (app: string, inviteId: string): Promise<void> =>
  api.delete(apiPath`/koala-people/apps/${app}/invites/${inviteId}`).then(() => undefined)

export const getProjectRoles = (projectId: string): Promise<ProjectRole[]> =>
  api.get<{ roles: ProjectRole[] }>(apiPath`/projects/${projectId}/roles`).then((r) => r.data.roles)

export const saveProjectRoles = (projectId: string, roles: readonly ProjectRole[]): Promise<ProjectRole[]> =>
  api.put<{ roles: ProjectRole[] }>(apiPath`/projects/${projectId}/roles`, { roles }).then((r) => r.data.roles)

export const setPersonRole = (projectId: string, personId: string, share: ProjectShare): Promise<PeopleOnProject['members'][number]> =>
  api.put<PeopleOnProject['members'][number]>(apiPath`/projects/${projectId}/people/${personId}`, share).then((r) => r.data)

export const listProjectPeople = (projectId: string): Promise<PeopleOnProject> =>
  api.get<PeopleOnProject>(apiPath`/projects/${projectId}/people`).then((r) => r.data)

export const listProjectMembers = (projectId: string): Promise<ProjectMembers> =>
  api.get<ProjectMembers>(apiPath`/projects/${projectId}/members`).then((r) => r.data)

export const inviteToProject = (projectId: string, email: string, as?: string): Promise<InviteSent> =>
  api.post<InviteSent>(apiPath`/projects/${projectId}/people`, { email, ...(as ? { as } : {}) }).then((r) => r.data)

export const withdrawInvite = (projectId: string, inviteId: string): Promise<void> =>
  api.delete(apiPath`/projects/${projectId}/invites/${inviteId}`).then(() => undefined)

export const removeFromProject = (projectId: string, personId: string): Promise<void> =>
  api.delete(apiPath`/projects/${projectId}/people/${personId}`).then(() => undefined)
