import { describe, expect, expectTypeOf, it } from 'vitest'
import { inviteToProject, listProjectPeople, PROJECT_PEOPLE_CHANGED, removeFromProject, withdrawInvite, type InviteSent, type PeopleOnProject } from './people'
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
  await backend.db.projects.saveProject({ id, name, ownerId: owner.id, createdAt: new Date().toISOString() } as ProjectMetadata)
  return id
}

expectTypeOf<Wire<ProjectPeopleView>>().toExtend<PeopleOnProject>()
expectTypeOf<Wire<BackendInviteSent>>().toExtend<InviteSent>()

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

  it('says what root refused in root\'s own words', async () => {
    const id = await ownersProject('Shed')
    await expect(inviteToProject(id, 'not an address')).rejects.toMatchObject({ response: { status: 400, data: { error: 'That is not an email address; check it and try again' } } })
    await expect(removeFromProject(id, 'nobody')).rejects.toMatchObject({ response: { status: 404, data: { error: 'That person is not on this project' } } })
  })
})
