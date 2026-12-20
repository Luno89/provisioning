import { describe, expect, expectTypeOf, it } from 'vitest'
import { inviteToProject, listKoalaPeople, removeFromApp, removeFromKoala, setAppRole, shareApp, withdrawAppInvite, type AppRoleHeld, type KoalaPeopleList } from './people'
import { ownersPeople } from '../../../test/backend/projects'
import type { Wire } from '../../../test/backend/wire'
import type { KoalaPeopleView } from '../../../../../backend/src/accounts/lib/project-people'
import type { AppRoleHeld as BackendAppRoleHeld } from '../../../../../backend/src/accounts/services/People'
import { joinCodeIn } from '../../../../../backend/src/accounts/testing/people'

const { side, ownersProject } = await ownersPeople({ role: 'instance' })

expectTypeOf<Wire<KoalaPeopleView>>().toExtend<KoalaPeopleList>()
expectTypeOf<Wire<BackendAppRoleHeld>>().toEqualTypeOf<AppRoleHeld>()

describe('everyone the Koala shares something with, as People in its settings asks root for them', () => {
  it('lists a person once with each project they joined and each invite waiting, then takes them off everything at once', async () => {
    const shop = await ownersProject('Shop')
    const blog = await ownersProject('Blog')
    await side.root.db.accounts.saveUser({ id: 'bo', email: 'bo@example.com', twoFactorEnabled: false, createdAt: 't', emailVerified: true })
    for (const id of [shop, blog]) {
      await inviteToProject(id, 'bo@example.com')
      expect(await side.root.people.join(joinCodeIn(side.root.sent.at(-1)!.message.text), { id: 'bo', email: 'bo@example.com' })).toMatchObject({ ok: true })
    }
    await inviteToProject(blog, 'cy@example.com')
    const listed = await listKoalaPeople()
    expect(listed.people).toEqual([{ personId: 'bo', email: 'bo@example.com', apps: [], projects: [
      expect.objectContaining({ projectId: blog, name: 'Blog' }),
      expect.objectContaining({ projectId: shop, name: 'Shop' }),
    ] }])
    expect(listed.invites).toEqual([expect.objectContaining({ email: 'cy@example.com', projectId: blog, projectName: 'Blog' })])
    await removeFromKoala('bo')
    expect((await listKoalaPeople()).people).toEqual([])
    await expect(removeFromKoala('bo')).rejects.toMatchObject({ response: { status: 404, data: { error: 'Nothing on this Koala is shared with that person' } } })
  })

  it('shares an app on its own with its normal role, lists it with the apps that can be shared, changes the role, and takes it away', async () => {
    await side.root.db.accounts.saveUser({ id: 'dee', email: 'dee@example.com', twoFactorEnabled: false, createdAt: 't', emailVerified: true })
    const sent = await shareApp('dep-books', 'dee@example.com')
    expect(sent).toMatchObject({ emailed: true, invite: { email: 'dee@example.com' } })
    const waiting = await shareApp('dep-books', 'eve@example.com', 'admin')
    expect(await side.root.people.join(joinCodeIn(side.root.sent.at(-2)!.message.text), { id: 'dee', email: 'dee@example.com' })).toMatchObject({ ok: true })
    const listed = await listKoalaPeople()
    expect(listed.apps).toEqual([{ app: 'dep-books', name: 'Books', normal: 'user', admin: 'admin', choices: ['user', 'admin'] }])
    expect(listed.people).toEqual([{ personId: 'dee', email: 'dee@example.com', projects: [], apps: [{ app: 'dep-books', name: 'Books', as: 'user', joinedAt: expect.any(String) as unknown }] }])
    expect(listed.invites.filter((invite) => 'app' in invite)).toEqual([expect.objectContaining({ email: 'eve@example.com', app: 'dep-books', appName: 'Books', as: 'admin' })])
    expect(await setAppRole('dep-books', 'dee', 'admin')).toMatchObject({ app: 'dep-books', as: 'admin' })
    await expect(setAppRole('dep-books', 'dee', 'owner')).rejects.toMatchObject({ response: { status: 400, data: { error: 'Books has no role "owner"; its roles are user and admin' } } })
    await withdrawAppInvite('dep-books', waiting.invite.id)
    await removeFromApp('dep-books', 'dee')
    const after = await listKoalaPeople()
    expect([after.people, after.invites.filter((invite) => 'app' in invite)]).toEqual([[], []])
    await expect(removeFromApp('dep-books', 'dee')).rejects.toMatchObject({ response: { status: 404, data: { error: 'That app is not shared with that person' } } })
  })
})
