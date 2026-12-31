import { api } from '../../api/client'
import type { Invitation, Joined, SharedThing, SharedWithYou } from './types'
import { apiPath } from '@koala/engine-core/url-path'
import type { SecurityEventsShown, SessionListed, Invite, MintedInvite, MyRemovalProgress, PasswordReset, PersonEntry, ProjectInviteLimits, ProjectInvitePerson, Proof, RemovalPreview, RemovalStarted, RemovalState, TwoFactorChange, TwoFactorSaved } from './types'

export const accountKeys = {
  removal: () => ['account', 'removal'] as const,
  myRemovalProgress: (progress: string) => ['account', 'removal', 'progress', progress] as const,
  people: () => ['admin', 'people'] as const,
  personRemoval: (id: string) => ['admin', 'people', id, 'removal'] as const,
  invites: () => ['admin', 'invites'] as const,
  projectInvites: () => ['admin', 'project-invites'] as const,
  sessions: () => ['account', 'sessions'] as const,
  apiClients: () => ['account', 'api-clients'] as const,
  security: () => ['account', 'security'] as const,
}

export const getSecurityEvents = (before?: string): Promise<SecurityEventsShown> =>
  api.get<SecurityEventsShown>('/account/security', { params: before ? { before } : {} }).then((r) => r.data)

export const endCliSignIn = (id: string): Promise<void> =>
  api.post(apiPath`/account/security/${id}/end-sign-in`, {}).then(() => undefined)

export const getProjectInviteLimits = (): Promise<ProjectInviteLimits> =>
  api.get<ProjectInviteLimits>('/admin/project-invites').then((r) => r.data)

export const setProjectInviteLimits = (limits: { accounts?: number; perHour?: number }): Promise<{ accounts: number; perHour: number }> =>
  api.put<{ accounts: number; perHour: number }>('/admin/project-invites', limits).then((r) => r.data)

export const setOwnInviteAccounts = (id: string, accounts: number | null): Promise<ProjectInvitePerson> =>
  api.put<ProjectInvitePerson>(apiPath`/admin/people/${id}/project-invites`, { accounts }).then((r) => r.data)

export const listInvites = (): Promise<Invite[]> =>
  api.get<Invite[]>('/admin/invites').then((r) => r.data)

export const mintInvite = (): Promise<MintedInvite> =>
  api.post<MintedInvite>('/admin/invites', {}).then((r) => r.data)

export const getRemovalPreview = (): Promise<RemovalPreview> =>
  api.get<RemovalPreview>('/account/removal').then((r) => r.data)

export const removeMyAccount = (confirm: string, proof: Proof): Promise<RemovalStarted> =>
  api.delete<RemovalStarted>('/account', { data: { confirm, ...proof } }).then((r) => r.data)

export const getMyRemovalProgress = (progress: string): Promise<MyRemovalProgress> =>
  api.get<MyRemovalProgress>('/account/removal/progress', { headers: { authorization: `Bearer ${progress}` } }).then((r) => r.data)

export const listPeople = (): Promise<PersonEntry[]> =>
  api.get<{ people: PersonEntry[] }>('/admin/people').then((r) => r.data.people)

export const getPersonRemoval = (id: string): Promise<RemovalPreview> =>
  api.get<RemovalPreview>(apiPath`/admin/people/${id}/removal`).then((r) => r.data)

export const removePerson = (id: string, confirm: string): Promise<RemovalState> =>
  api.delete<{ state: RemovalState }>(apiPath`/admin/people/${id}`, { data: { confirm } }).then((r) => r.data.state)

export const listSessions = (): Promise<SessionListed[]> =>
  api.get<{ sessions: SessionListed[] }>('/auth/sessions').then((r) => r.data.sessions)

export const getApiClientsRevoked = (): Promise<{ revokedApiClients: number }> =>
  api.get<{ revokedApiClients: number }>('/auth/api-clients').then((r) => r.data)

export const endOtherSessions = (): Promise<{ revokedApiClients: number }> =>
  api.post<{ revokedApiClients: number }>('/auth/sessions/end-others', {}).then((r) => r.data)

export const forgotPassword = (email: string): Promise<PasswordReset> =>
  api.post<PasswordReset>('/auth/password/forgot', { email }).then((r) => r.data)

export const resendPasswordReset = (id: string): Promise<PasswordReset> =>
  api.post<PasswordReset>('/auth/password/forgot/resend', { id }).then((r) => r.data)

export const resetPassword = (body: { id: string; code: string; password: string }): Promise<{ email: string }> =>
  api.post<{ email: string }>('/auth/password/reset', body).then((r) => r.data)

export const changePassword = (body: { password: string; current?: string; code?: string }): Promise<void> =>
  api.post('/auth/password', body).then(() => undefined)

export const sendConfirmCode = (): Promise<void> =>
  api.post('/auth/confirm/code', {}).then(() => undefined)

export const saveTwoFactor = (change: TwoFactorChange, proof: Proof): Promise<TwoFactorSaved> =>
  api.post<TwoFactorSaved>('/auth/2fa/settings', { ...change, ...proof }).then((r) => r.data)

export const joinKeys = {
  invitation: (code: string) => ['people', 'invitation', code] as const,
  projectsOn: () => ['people', 'projects-on'] as const,
}

export const getInvitation = (code: string): Promise<Invitation> =>
  api.get<Invitation>(apiPath`/people/invitation/${code}`).then((r) => r.data)

export const joinProject = (code: string): Promise<Joined> =>
  api.post<Joined>('/people/join', { code }).then((r) => r.data)

export const listProjectsOn = (): Promise<SharedWithYou> =>
  api.get<SharedWithYou>('/people/projects').then((r) => r.data)

export const leaveShare = (instanceId: string, thing: SharedThing): Promise<void> =>
  api.delete(thing.kind === 'project' ? apiPath`/people/projects/${instanceId}/${thing.id}` : apiPath`/people/apps/${instanceId}/${thing.id}`).then(() => undefined)
