import { describe, expect, expectTypeOf, it } from 'vitest'
import { getInvitation, joinProject, leaveShare, listProjectsOn } from './api'
import type { Invitation, Joined, SharedThing, SharedWithYou } from './types'
import type { SharedThing as BackendSharedThing } from '../../../../backend/src/platform/lib/types'
import { startBackend } from '../../test/backend/site'
import type { Wire } from '../../test/backend/wire'
import { peopleRouter, type KoalaStanding } from '../../../../backend/src/accounts/routes/people'
import { joinCodeIn, peopleAtRoot, type PeopleAtRoot } from '../../../../backend/src/accounts/testing/people'
import type { AppOnKoala, Invitation as BackendInvitation, Joined as BackendJoined, SharedWithPerson } from '../../../../backend/src/accounts/services/People'

let people: PeopleAtRoot | undefined
const standing = new Map<string, KoalaStanding>()
const apps: Record<string, AppOnKoala[]> = {}

const backend = await startBackend((site) => {
  people = peopleAtRoot(site.db, { apps })
  site.api.use('/people', peopleRouter({ people: people.people, standingOf: async (instanceId) => standing.get(instanceId) ?? { open: true } }))
}, { role: 'root' })

expectTypeOf<Wire<BackendInvitation>>().toExtend<Invitation>()
expectTypeOf<Wire<BackendJoined>>().toExtend<Joined>()
expectTypeOf<Wire<BackendSharedThing>>().toEqualTypeOf<SharedThing>()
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
    await leaveShare(`inst-${owner.id}`, { kind: 'project', id: 'p1' })
    expect(await listProjectsOn()).toEqual({ projects: [], apps: [] })
    await expect(leaveShare(`inst-${owner.id}`, { kind: 'project', id: 'p1' })).rejects.toMatchObject({ response: { status: 404, data: { error: 'You are not on that project' } } })
  })

  it('reads an app shared on its own, joins it, opens it at its address from the launcher, and leaves it', async () => {
    const owner = await backend.signIn('ann@example.com')
    standing.set(`inst-${owner.id}`, { open: true })
    apps[`inst-${owner.id}`] = [{ app: 'dep-books', name: 'Books', normal: 'user', admin: 'admin', choices: ['user', 'admin'], address: 'https://books.ann.example' }]
    const sent = await people!.people.shareApp({ instanceId: `inst-${owner.id}`, ownerId: owner.id, app: 'dep-books', email: 'cy@example.com' })
    if (!sent.ok) throw new Error(sent.error)
    const code = joinCodeIn(people!.sent.at(-1)!.message.text)
    expect(await getInvitation(code)).toEqual({ appName: 'Books', inviterEmail: 'ann@example.com', email: 'cy@example.com', state: 'open' })
    await backend.signInAnother('cy@example.com')
    expect(await joinProject(code)).toEqual({ instanceId: `inst-${owner.id}`, app: 'dep-books', appName: 'Books', address: 'https://books.ann.example' })
    expect(await listProjectsOn()).toEqual({ projects: [], apps: [{ instanceId: `inst-${owner.id}`, app: 'dep-books', name: 'Books', address: 'https://books.ann.example', ownerEmail: 'ann@example.com', open: true }] })
    await leaveShare(`inst-${owner.id}`, { kind: 'app', id: 'dep-books' })
    expect(await listProjectsOn()).toEqual({ projects: [], apps: [] })
    await expect(leaveShare(`inst-${owner.id}`, { kind: 'app', id: 'dep-books' })).rejects.toMatchObject({ response: { status: 404, data: { error: 'That app is not shared with you' } } })
  })

  it('says there is no such invite, and refuses a join by another address in root\'s words', async () => {
    const owner = await backend.signIn('ann@example.com')
    const code = await invited(owner.id, 'p2', 'dee@example.com')
    await expect(getInvitation('no-such-code')).rejects.toMatchObject({ response: { status: 404, data: { error: 'There is no such invite' } } })
    await backend.signInAnother('eve@example.com')
    await expect(joinProject(code)).rejects.toMatchObject({ response: { status: 403, data: { error: 'This invite is for dee@example.com; sign in with that address' } } })
  })
})
