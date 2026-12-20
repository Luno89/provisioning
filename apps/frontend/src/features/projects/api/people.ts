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
  invites: { id: string; email: string; createdAt: string; expiresAt: string }[]
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `KoalaPeopleView` in apps/backend/src/accounts/lib/project-people.ts, which GET /api/koala-people
 * answers; koala-people.integration.test.ts holds them equal.
 */
export interface KoalaPeopleList {
  people: {
    personId: string
    email: string
    projects: ({ projectId: string; name: string; joinedAt: string } & ProjectShare)[]
    apps: { app: string; name: string; projectId: string; as: string }[]
  }[]
  invites: (PeopleOnProject['invites'][number] & { projectId: string; projectName: string })[]
}

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `GRANTABLE_PROJECT_ACTIONS`, `ProjectRole` and `ProjectShare` in apps/backend/src/platform/lib/permissions.ts;
 * people.integration.test.ts holds them equal.
 */
export const GRANTABLE_PROJECT_ACTIONS = ['message', 'ask', 'propose', 'work', 'see-builds', 'build', 'promote', 'see-secrets', 'see-env'] as const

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
  everyone: () => ['koala-people'] as const,
}

export const listKoalaPeople = (): Promise<KoalaPeopleList> =>
  api.get<KoalaPeopleList>('/koala-people').then((r) => r.data)

export const removeFromKoala = (personId: string): Promise<void> =>
  api.delete(apiPath`/koala-people/${personId}`).then(() => undefined)

export const getProjectRoles = (projectId: string): Promise<ProjectRole[]> =>
  api.get<{ roles: ProjectRole[] }>(apiPath`/projects/${projectId}/roles`).then((r) => r.data.roles)

export const saveProjectRoles = (projectId: string, roles: readonly ProjectRole[]): Promise<ProjectRole[]> =>
  api.put<{ roles: ProjectRole[] }>(apiPath`/projects/${projectId}/roles`, { roles }).then((r) => r.data.roles)

export const setPersonRole = (projectId: string, personId: string, share: ProjectShare): Promise<PeopleOnProject['members'][number]> =>
  api.put<PeopleOnProject['members'][number]>(apiPath`/projects/${projectId}/people/${personId}`, share).then((r) => r.data)

export const listProjectPeople = (projectId: string): Promise<PeopleOnProject> =>
  api.get<PeopleOnProject>(apiPath`/projects/${projectId}/people`).then((r) => r.data)

export const inviteToProject = (projectId: string, email: string): Promise<InviteSent> =>
  api.post<InviteSent>(apiPath`/projects/${projectId}/people`, { email }).then((r) => r.data)

export const withdrawInvite = (projectId: string, inviteId: string): Promise<void> =>
  api.delete(apiPath`/projects/${projectId}/invites/${inviteId}`).then(() => undefined)

export const removeFromProject = (projectId: string, personId: string): Promise<void> =>
  api.delete(apiPath`/projects/${projectId}/people/${personId}`).then(() => undefined)
