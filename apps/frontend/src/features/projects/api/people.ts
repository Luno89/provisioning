import { api } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `ProjectPeopleView` and `InviteSent` in apps/backend/src/accounts/lib/project-people.ts and
 * apps/backend/src/accounts/services/ProjectPeople.ts, and `PROJECT_PEOPLE_CHANGED` in
 * apps/backend/src/instances/lib/instance-watch.ts; people.integration.test.ts holds them equal.
 */
export interface PeopleOnProject {
  members: { personId: string; email: string; joinedAt: string }[]
  invites: { id: string; email: string; createdAt: string; expiresAt: string }[]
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
}

export const listProjectPeople = (projectId: string): Promise<PeopleOnProject> =>
  api.get<PeopleOnProject>(apiPath`/projects/${projectId}/people`).then((r) => r.data)

export const inviteToProject = (projectId: string, email: string): Promise<InviteSent> =>
  api.post<InviteSent>(apiPath`/projects/${projectId}/people`, { email }).then((r) => r.data)

export const withdrawInvite = (projectId: string, inviteId: string): Promise<void> =>
  api.delete(apiPath`/projects/${projectId}/invites/${inviteId}`).then(() => undefined)

export const removeFromProject = (projectId: string, personId: string): Promise<void> =>
  api.delete(apiPath`/projects/${projectId}/people/${personId}`).then(() => undefined)
