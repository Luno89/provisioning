import { describe, expect, expectTypeOf, it } from 'vitest'
import { HOME_CHANGED, getHome, type HomeLine, type HomeView } from './home'
import { startBackend } from '../../../test/backend/site'
import { homeOf } from '../../../test/backend/home'
import type { Wire } from '../../../test/backend/wire'
import { HOME_CHANGED as BACKEND_HOME_CHANGED, type AttentionRead, type HomeLine as BackendHomeLine, type HomeView as BackendHomeView } from '../../../../../backend/src/home/lib/needs-you'
import { quietAttention as quiet } from '../../../../../backend/src/home/testing/quiet'

const reads = { attention: async (): Promise<AttentionRead> => quiet }

const backend = await startBackend((site) => { homeOf(site, { overview: () => reads.attention() }) }, { role: 'instance' })

const SHOP = { id: 'p-shop', name: 'Shop' }
await backend.db.projects.saveProject({ ...SHOP, ownerId: 'owner-1', appType: 'gitapp', roles: [], createdAt: 't' } as never)
await backend.db.infrastructure.savePendingApproval({ id: 'a1', ownerId: 'owner-1', leafId: 'l1', command: 'npm ci', status: 'pending', createdAt: '2026-12-28T10:01:00Z' })
await backend.db.releases.saveOdooRelease({ id: 'r1', ownerId: 'owner-1', projectId: SHOP.id, pipelineRunId: 'run', commit: 'abcdef123456', image: 'i', state: 'preview', startedAt: 'then', updatedAt: '2026-12-28T08:00:00Z' })

expectTypeOf<Wire<BackendHomeLine>>().toExtend<HomeLine>()
expectTypeOf<Wire<BackendHomeView>>().toExtend<HomeView>()

describe('what Home reads from the backend', () => {
  it('names the event the backend tells a person\'s pages with', () => {
    expect(HOME_CHANGED).toBe(BACKEND_HOME_CHANGED)
  })

  it('answers the owner what needs them, counted, each line with where it leads', async () => {
    await backend.signIn()
    const home = await getHome()
    expect(home.needsYou.count).toBe(2)
    expect(home.needsYou.unread).toEqual([])
    expect(home.needsYou.lines).toEqual([
      { id: 'approval:a1', kind: 'approval', approval: { id: 'a1', leafId: 'l1', command: 'npm ci', createdAt: '2026-12-28T10:01:00Z' } },
      { id: 'release:r1', kind: 'release', release: { id: 'r1', projectId: SHOP.id, project: 'Shop', commit: 'abcdef123456', since: '2026-12-28T08:00:00Z' }, opens: { kind: 'project', id: SHOP.id, tab: 'releases' } },
    ])
  })

  it('has a line for a message that names the owner, leading to its room', async () => {
    await backend.db.engine.saveConversation({ id: 'channel-p-shop', ownerId: 'owner-1', title: 'Shop', kind: 'channel', projectId: SHOP.id, messages: [{ id: 'm1', role: 'user', author: { kind: 'person', id: 'gone' }, content: '@owner@koala.test look', at: '2026-12-28T10:00:00Z' }], createdAt: 't', updatedAt: 't' })
    const { lines } = (await getHome()).needsYou
    await backend.db.engine.deleteConversation('channel-p-shop')
    expect(lines.filter((line) => line.kind === 'named')).toEqual([
      { id: 'named:channel-p-shop:m1', kind: 'named', message: { conversationId: 'channel-p-shop', messageId: 'm1', projectId: SHOP.id, project: 'Shop', room: 'general', title: '# general', by: 'Someone', said: '@owner@koala.test look', at: '2026-12-28T10:00:00Z' }, opens: { kind: 'room', projectId: SHOP.id, room: 'general' } },
    ])
  })

  it('has a line for a design that waits, leading to its project once its room is gone', async () => {
    await backend.db.projects.saveDesign({ id: 'd1', ownerId: 'owner-1', projectId: SHOP.id, conversationId: 'gone', title: 'Portal', options: [], createdAt: 't', updatedAt: 't' })
    const { lines } = (await getHome()).needsYou
    await backend.db.projects.setDesignApproval('owner-1', 'd1', { optionId: 'o1', version: 1, by: 'owner-1', at: 't' })
    expect(lines.filter((line) => line.kind === 'design')).toEqual([
      { id: 'design:d1', kind: 'design', design: { designId: 'd1', title: 'Portal', projectId: SHOP.id, project: 'Shop', roomTitle: 'a room since deleted', since: 't' }, opens: { kind: 'project', id: SHOP.id } },
    ])
  })

  it('names what could not be read beside what could, rather than failing or leaving it out', async () => {
    reads.attention = async () => { throw new Error('the clusters did not answer') }
    const home = await getHome()
    reads.attention = async () => quiet
    expect(home.needsYou.unread).toEqual([{ what: 'what is broken or failed', why: 'the clusters did not answer' }])
    expect(home.needsYou.count).toBe(2)
  })

  it('refuses someone who is only on a project', async () => {
    await backend.signInOn(SHOP, 'sam@example.com')
    await expect(getHome()).rejects.toMatchObject({ response: { status: 403, data: { error: 'Only the owner of this Koala uses it beyond the projects they share.' } } })
  })
})
