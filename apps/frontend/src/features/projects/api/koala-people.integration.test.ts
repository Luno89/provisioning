import { describe, expect, expectTypeOf, it } from 'vitest'
import { inviteToProject, listKoalaPeople, removeFromKoala, type KoalaPeopleList } from './people'
import { ownersPeople } from '../../../test/backend/projects'
import type { Wire } from '../../../test/backend/wire'
import type { KoalaPeopleView } from '../../../../../backend/src/accounts/lib/project-people'
import { joinCodeIn } from '../../../../../backend/src/accounts/testing/people'

const { side, ownersProject } = await ownersPeople({ role: 'instance' })

expectTypeOf<Wire<KoalaPeopleView>>().toExtend<KoalaPeopleList>()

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
})
