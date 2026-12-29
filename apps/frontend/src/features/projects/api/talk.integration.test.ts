import { describe, expect, expectTypeOf, it } from 'vitest'
import { READ_CHANGED, getTalk, type Talk } from './talk'
import { markRoomRead, type SinceLastHere } from '../../engine/api/chat-pack'
import { ownersPeople } from '../../../test/backend/projects'
import type { Wire } from '../../../test/backend/wire'
import type { Talk as BackendTalk } from '../../../../../backend/src/projects/lib/talk'
import { READ_CHANGED as BACKEND_READ_CHANGED } from '../../../../../backend/src/engine-host/temporal/stream-worker'

const { backend, ownersProject } = await ownersPeople({ role: 'instance' })
const id = await ownersProject('Shop')
const said = (message: string, who: string, content: string, at: string) => ({ id: message, role: 'user' as const, author: { kind: 'person' as const, id: who }, content, at })
const OWNER = (await backend.db.projects.getProjects()).find((project) => project.id === id)!.ownerId!
await backend.db.engine.saveConversation({
  id: `channel-${id}`, ownerId: OWNER, title: 'Shop', kind: 'channel', projectId: id, createdAt: 't', updatedAt: 't',
  messages: [said('m1', OWNER, 'Checkout goes live Friday', '2026-12-19T09:00:00.000Z'), said('m2', OWNER, '@bo can you check it?', '2026-12-19T09:01:00.000Z')],
})

expectTypeOf<Wire<BackendTalk>>().toExtend<Talk>()

describe('what a person has not read, as the pages read it', () => {
  it('names the event the backend tells the person\'s other pages with', () => {
    expect(READ_CHANGED).toBe(BACKEND_READ_CHANGED)
  })

  it('counts for someone on the project what names them until they read the room, keeps the room they were last in, and tells them on coming back what they missed', async () => {
    await backend.signInOn({ id, name: 'Shop' }, 'bo@example.com')
    const [before] = (await getTalk()).projects
    expect(before).toMatchObject({ id, name: 'Shop', unread: 1, named: 1, rooms: [{ room: 'general', title: '# general', unread: 1, named: 1 }] })
    expect(before!.last).toMatchObject({ said: '@bo can you check it?', room: 'general' })
    expect(before!.lastRoom).toBeUndefined()

    expect(await markRoomRead(`channel-${id}`, 'm1')).toBeUndefined()
    const missed = await markRoomRead(`channel-${id}`, 'm2')
    expect(missed).toEqual({ at: expect.any(String) as string, messageId: 'm2', messages: 1 } satisfies SinceLastHere)

    const [after] = (await getTalk()).projects
    expect(after).toMatchObject({ unread: 0, named: 0, lastRoom: { room: 'general' } })
  })

  it('answers someone on another project nothing of this one, and refuses to mark its room', async () => {
    const other = await ownersProject('Books')
    await backend.signInOn({ id: other, name: 'Books' }, 'cy@example.com')
    expect((await getTalk()).projects.map((project) => project.id)).toEqual([other])
    await expect(markRoomRead(`channel-${id}`)).rejects.toMatchObject({ response: { status: 404 } })
  })
})
