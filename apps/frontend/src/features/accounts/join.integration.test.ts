import { describe, expect, expectTypeOf, it } from 'vitest'
import { getInvitation, joinProject, leaveShare, listProjectsOn } from './api'
import type { Invitation, Joined, SharedWithYou } from './types'
import { startBackend } from '../../test/backend/site'
import type { Wire } from '../../test/backend/wire'
import { peopleRouter, type KoalaStanding } from '../../../../backend/src/accounts/routes/people'
import { joinCodeIn, peopleAtRoot, type PeopleAtRoot } from '../../../../backend/src/accounts/testing/people'
import type { Invitation as BackendInvitation, Joined as BackendJoined, SharedWithPerson } from '../../../../backend/src/accounts/services/People'

let people: PeopleAtRoot | undefined
const standing = new Map<string, KoalaStanding>()

const backend = await startBackend((site) => {
  people = peopleAtRoot(site.db)
  site.api.use('/people', peopleRouter({ people: people.people, standingOf: async (instanceId) => standing.get(instanceId) ?? { open: true } }))
}, { role: 'root' })

expectTypeOf<Wire<BackendInvitation>>().toExtend<Invitation>()
expectTypeOf<Wire<BackendJoined>>().toExtend<Joined>()
expectTypeOf<Wire<SharedWithPerson['projects'][number]>>().toExtend<Omit<SharedWithYou['projects'][number], 'open' | 'offlineSince'>>()
expectTypeOf<Wire<SharedWithPerson['apps'][number]>>().toExtend<Omit<SharedWithYou['apps'][number], 'open' | 'offlineSince'>>()

const invited = async (ownerId: string, projectId: string, email: string): Promise<string> => {
  const sent = await people!.people.invite({ instanceId: `inst-${ownerId}`, ownerId, projectId, projectName: `Project ${projectId}`, email })
  if (!sent.ok) throw new Error(sent.error)
  return joinCodeIn(people!.sent.at(-1)!.message.text)
}

describe('joining a project at root, as the join page and the home page ask', () => {
  it('reads an invite, joins it as the invited address, and lists the project with whether its Koala opens', async () => {
    const owner = await backend.signIn('ann@example.com')
    const code = await invited(owner.id, 'p1', 'bo@example.com')
    expect(await getInvitation(code)).toEqual({ projectName: 'Project p1', inviterEmail: 'ann@example.com', email: 'bo@example.com', state: 'open' })
    await backend.signInAnother('bo@example.com')
    expect(await joinProject(code)).toEqual({ instanceId: `inst-${owner.id}`, projectId: 'p1', projectName: 'Project p1' })
    expect(await getInvitation(code)).toMatchObject({ state: 'used' })
    standing.set(`inst-${owner.id}`, { open: false, offlineSince: '2026-12-18T09:00:00.000Z' })
    const listed: SharedWithYou = await listProjectsOn()
    expect(listed).toEqual({ projects: [{ instanceId: `inst-${owner.id}`, projectId: 'p1', name: 'Project p1', ownerEmail: 'ann@example.com', open: false, offlineSince: '2026-12-18T09:00:00.000Z' }], apps: [] })
    await leaveShare(`inst-${owner.id}`, 'p1')
    expect(await listProjectsOn()).toEqual({ projects: [], apps: [] })
    await expect(leaveShare(`inst-${owner.id}`, 'p1')).rejects.toMatchObject({ response: { status: 404, data: { error: 'You are not on that project' } } })
  })

  it('says there is no such invite, and refuses a join by another address in root\'s words', async () => {
    const owner = await backend.signIn('ann@example.com')
    const code = await invited(owner.id, 'p2', 'dee@example.com')
    await expect(getInvitation('no-such-code')).rejects.toMatchObject({ response: { status: 404, data: { error: 'There is no such invite' } } })
    await backend.signInAnother('eve@example.com')
    await expect(joinProject(code)).rejects.toMatchObject({ response: { status: 403, data: { error: 'This invite is for dee@example.com; sign in with that address' } } })
  })
})
