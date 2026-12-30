import { describe, expect, expectTypeOf, it } from 'vitest'
import { approveDesign, changeDesign, getDesignPages, getDesigns, takeDesignBack, type DesignPageShown, type ProjectDesign } from './designs'
import { ownersPeople } from '../../../test/backend/projects'
import type { Wire } from '../../../test/backend/wire'
import type { DesignView } from '../../../../../backend/src/projects/services/DesignService'
import type { PageShown } from '../../../../../backend/src/projects/services/DesignBook'

const { backend, side, ownersProject } = await ownersPeople({ role: 'instance' })
const id = await ownersProject('Shop')
const OWNER = (await backend.db.projects.getProjects()).find((project) => project.id === id)!.ownerId!
const ROOM = `channel-${id}`
await backend.db.engine.saveConversation({ id: ROOM, ownerId: OWNER, title: 'Shop', kind: 'channel', projectId: id, createdAt: 't', updatedAt: 't', messages: [] })

expectTypeOf<Wire<DesignView>>().toExtend<ProjectDesign>()
expectTypeOf<Wire<PageShown>>().toExtend<DesignPageShown>()

const shown = async (over: Record<string, unknown> = {}) => {
  const design = await side.designBook.show({ ownerId: OWNER, conversationId: ROOM }, { title: 'Portal colours', options: [{ name: 'Green header', pages: [{ name: 'Sign in', html: '<h1>Green</h1>' }, { name: 'Orders', html: '<h1>Orders</h1>' }] }, { name: 'White header', pages: [{ name: 'Sign in', html: '<h1>White</h1>' }] }], ...over })
  if (!design.ok) throw new Error(design.error)
  return design.design.id
}

describe('the designs Koala showed on a project, as its pages read them', () => {
  it('are listed with their options and versions, opened page by page, and approved by someone the owner invited, which the room is told', async () => {
    const design = await shown()
    await shown({ designId: design, options: [{ name: 'Green header', pages: [{ name: 'Sign in', html: '<h1>Greener</h1>' }] }] })
    await backend.signInOn({ id, name: 'Shop' }, 'bo@example.com')
    const [listed] = await getDesigns(id)
    expect(listed).toMatchObject({ id: design, title: 'Portal colours', room: 'general', roomTitle: '# general', stands: 'waiting', options: [{ id: 'o1', name: 'Green header', versions: [{ number: 1, by: 'Koala', pages: ['Sign in', 'Orders'] }, { number: 2, pages: ['Sign in'] }] }, { id: 'o2', name: 'White header' }] })
    expect(await getDesignPages(id, design, { optionId: 'o1', version: 1 })).toEqual([{ name: 'Sign in', html: '<h1>Green</h1>' }, { name: 'Orders', html: '<h1>Orders</h1>' }])

    expect(await approveDesign(id, design, { optionId: 'o1', version: 2 })).toBeUndefined()
    expect((await getDesigns(id))[0]).toMatchObject({ stands: 'approved', approval: { optionId: 'o1', version: 2, by: 'You', canTakeBack: true } })
    const notices = (await backend.db.engine.getConversation(OWNER, ROOM))!.messages.flatMap((message) => message.notice ?? [])
    expect(notices).toMatchObject([{ kind: 'design-approved' }])

    expect(await takeDesignBack(id, design)).toBeUndefined()
    expect((await getDesigns(id))[0]).toMatchObject({ stands: 'waiting' })
  })

  it('are changed by hand by someone the owner invited: a version of theirs with the page they left alone, and the room is told', async () => {
    const design = await shown()
    await backend.signInOn({ id, name: 'Shop' }, 'dee@example.com')
    expect(await changeDesign(id, design, { optionId: 'o1', version: 1 }, [{ page: 2, html: '<h1>My orders</h1>' }])).toEqual({ version: 2 })
    expect((await getDesigns(id)).find((held) => held.id === design)?.options[0]?.versions).toMatchObject([{ number: 1, by: 'Koala' }, { number: 2, by: 'You', pages: ['Sign in', 'Orders'] }])
    expect(await getDesignPages(id, design, { optionId: 'o1', version: 2 })).toEqual([{ name: 'Sign in', html: '<h1>Green</h1>' }, { name: 'Orders', html: '<h1>My orders</h1>' }])
    expect((await backend.db.engine.getConversation(OWNER, ROOM))!.messages.at(-1)?.notice).toMatchObject({ kind: 'design-changed', text: 'dee@example.com changed “Portal colours”, Green header: Orders. It is kept as version 2, beside every earlier one.' })
    await expect(changeDesign(id, design, { optionId: 'o1', version: 2 }, [])).rejects.toMatchObject({ response: { status: 400 } })
  })

  it('answers someone on another project nothing of them', async () => {
    const design = await shown()
    const other = await ownersProject('Books')
    await backend.signInOn({ id: other, name: 'Books' }, 'cy@example.com')
    const missing = { response: { status: 404 } }
    await expect(getDesigns(id)).rejects.toMatchObject(missing)
    await expect(getDesignPages(id, design, { optionId: 'o1', version: 1 })).rejects.toMatchObject(missing)
    await expect(approveDesign(id, design, { optionId: 'o1', version: 1 })).rejects.toMatchObject(missing)
    await expect(changeDesign(id, design, { optionId: 'o1', version: 1 }, [{ page: 1, html: '<p>x</p>' }])).rejects.toMatchObject(missing)
    await expect(takeDesignBack(id, design)).rejects.toMatchObject(missing)
  })

  it('refuses the approval to someone whose role lets them only write, who still opens the pages', async () => {
    const design = await shown()
    const project = (await backend.db.projects.getProjects()).find((held) => held.id === id)!
    await backend.db.projects.saveProjectInfo({ id, roles: project.roles!.map((role) => ({ ...role, actions: ['message' as const] })) })
    await backend.signInOn({ id, name: 'Shop' }, 'lee@example.com')
    expect(await getDesignPages(id, design, { optionId: 'o2', version: 1 })).toEqual([{ name: 'Sign in', html: '<h1>White</h1>' }])
    await expect(approveDesign(id, design, { optionId: 'o2', version: 1 })).rejects.toMatchObject({ response: { status: 403, data: { error: 'Your role on this project does not let you approve its designs.' } } })
  })
})
