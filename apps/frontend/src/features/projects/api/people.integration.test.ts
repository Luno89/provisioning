import { describe, expect, expectTypeOf, it } from 'vitest'
import { getProjectRoles, GRANTABLE_PROJECT_ACTIONS, inviteToProject, listProjectPeople, PROJECT_PEOPLE_CHANGED, removeFromProject, saveProjectRoles, setPersonRole, withdrawInvite, type InviteSent, type PeopleOnProject, type ProjectRole } from './people'
import { COLLABORATOR_ROLE, GRANTABLE_PROJECT_ACTIONS as BACKEND_GRANTABLE, type ProjectRole as BackendProjectRole } from '../../../../../backend/src/platform/lib/permissions'
import type { ProjectMetadata } from '../../../../../backend/src/platform/lib/types'
import { startBackend } from '../../../test/backend/site'
import { projectsOf, type ProjectsSide } from '../../../test/backend/projects'
import type { Wire } from '../../../test/backend/wire'
import type { ProjectPeopleView } from '../../../../../backend/src/accounts/lib/project-people'
import type { InviteSent as BackendInviteSent } from '../../../../../backend/src/accounts/services/ProjectPeople'
import { PROJECT_PEOPLE_CHANGED as BACKEND_PEOPLE_CHANGED } from '../../../../../backend/src/instances/lib/instance-watch'
import { joinCodeIn } from '../../../../../backend/src/accounts/testing/project-people'

let side: ProjectsSide | undefined

const backend = await startBackend(async (site) => { side = await projectsOf(site) })
const owner = await backend.signIn()
await side!.root.ownerIs(owner)

const ownersProject = async (name: string): Promise<string> => {
  const id = `p-${name.toLowerCase()}`
  await backend.db.projects.saveProject({ id, name, ownerId: owner.id, roles: [COLLABORATOR_ROLE], createdAt: new Date().toISOString() } as ProjectMetadata)
  return id
}

expectTypeOf<Wire<ProjectPeopleView>>().toExtend<PeopleOnProject>()
expectTypeOf<Wire<BackendInviteSent>>().toExtend<InviteSent>()
expectTypeOf<Wire<BackendProjectRole>>().toExtend<ProjectRole>()

describe('the people on a project, as People in its settings asks root for them', () => {
  it('listens for the event root\'s change arrives as', () => {
    expect(PROJECT_PEOPLE_CHANGED).toBe(BACKEND_PEOPLE_CHANGED)
  })

  it('invites an address, lists it waiting, withdraws it, and lists who joined until they are removed', async () => {
    const id = await ownersProject('Shop')
    const sent = await inviteToProject(id, 'bo@example.com')
    expect(sent).toMatchObject({ emailed: true, invite: { email: 'bo@example.com' } })
    expect(await listProjectPeople(id)).toEqual({ members: [], invites: [expect.objectContaining({ id: sent.invite.id, email: 'bo@example.com' })] })
    await withdrawInvite(id, sent.invite.id)
    expect(await listProjectPeople(id)).toEqual({ members: [], invites: [] })

    await inviteToProject(id, 'cy@example.com')
    await side!.root.db.accounts.saveUser({ id: 'cy', email: 'cy@example.com', twoFactorEnabled: false, createdAt: 't', emailVerified: true })
    expect(await side!.root.people.join(joinCodeIn(side!.root.sent.at(-1)!.message.text), { id: 'cy', email: 'cy@example.com' })).toMatchObject({ ok: true })
    expect(await listProjectPeople(id)).toEqual({ members: [expect.objectContaining({ personId: 'cy', email: 'cy@example.com' })], invites: [] })
    await removeFromProject(id, 'cy')
    expect(await listProjectPeople(id)).toEqual({ members: [], invites: [] })
  })

  it('keeps the project\'s roles, gives someone on it one of them, and lists them holding it', async () => {
    const id = await ownersProject('Studio')
    const builder: ProjectRole = { id: 'builder', name: 'Builder', actions: ['message', 'ask', 'work', 'see-builds', 'build'] }
    expect(await getProjectRoles(id)).toEqual([{ id: 'collaborator', name: 'Collaborator', actions: ['message', 'ask', 'work', 'see-builds'], default: true }])
    const roles = await saveProjectRoles(id, [...await getProjectRoles(id), builder])
    expect(roles.map((role) => role.id)).toEqual(['collaborator', 'builder'])
    await inviteToProject(id, 'dee@example.com')
    await side!.root.db.accounts.saveUser({ id: 'dee', email: 'dee@example.com', twoFactorEnabled: false, createdAt: 't', emailVerified: true })
    await side!.root.people.join(joinCodeIn(side!.root.sent.at(-1)!.message.text), { id: 'dee', email: 'dee@example.com' })
    expect(await setPersonRole(id, 'dee', { as: 'builder', minus: ['ask'] })).toMatchObject({ personId: 'dee', as: 'builder', minus: ['ask'] })
    expect((await listProjectPeople(id)).members).toEqual([expect.objectContaining({ personId: 'dee', as: 'builder', minus: ['ask'] })])
    await expect(saveProjectRoles(id, roles.filter((role) => role.id !== 'builder'))).rejects.toMatchObject({ response: { status: 409, data: { error: 'Builder is held by dee@example.com; give them another role before removing it.' } } })
  })

  it('names what a role may hold as the server does', () => {
    expect(GRANTABLE_PROJECT_ACTIONS).toEqual(BACKEND_GRANTABLE)
  })

  it('says what root refused in root\'s own words', async () => {
    const id = await ownersProject('Shed')
    await expect(inviteToProject(id, 'not an address')).rejects.toMatchObject({ response: { status: 400, data: { error: 'That is not an email address; check it and try again' } } })
    await expect(removeFromProject(id, 'nobody')).rejects.toMatchObject({ response: { status: 404, data: { error: 'That person is not on this project' } } })
  })
})
