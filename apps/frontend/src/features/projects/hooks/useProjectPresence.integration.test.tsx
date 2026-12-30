import { useState } from 'react'
import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useSayTyping } from '../../engine/hooks/useSayTyping'
import { HERE_CHANGED, PROJECT_LEFT, PROJECT_OPEN, SAY_TYPING, TYPING, type TypingIn } from '../api/presence'
import { ProjectMembers } from '../components/People/ProjectMembers'
import { useProjectPresence } from './useProjectPresence'
import { useTypingStore } from '../stores/typing'
import { typingSaid } from '../lib/here'
import { getSocket, sayNow } from '../../platform'
import { startBackend, INSTANCE_ID, type Site } from '../../../test/backend/site'
import { projectsOf } from '../../../test/backend/projects'
import { pageSocketsOf, type PageSockets } from '../../../test/backend/sockets'
import { asItOpens, openPage } from '../../../test/backend/hooks'
import { COLLABORATOR_ROLE } from '../../../../../backend/src/platform/lib/permissions'
import * as backendPresence from '../../../../../backend/src/projects/services/ProjectPresence'

const SHOP = { id: 'p-shop', name: 'Shop' }
let site: Site | undefined
let sockets: PageSockets | undefined
const backend = await startBackend(async (given) => {
  site = given
  const projects = await projectsOf(given)
  await projects.root.ownerIs({ id: 'owner-1', email: 'owner@koala.test' })
  sockets = pageSocketsOf(given, { role: 'instance', instance: { id: INSTANCE_ID, ownerId: 'owner-1', rootUrl: 'http://root.test' } })
}, { role: 'instance' })
await backend.signIn()
await backend.db.projects.saveProject({ ...SHOP, ownerId: 'owner-1', appType: 'gitapp', roles: [COLLABORATOR_ROLE], createdAt: 't' })
await backend.db.engine.saveConversation({ id: 'channel-p-shop', ownerId: 'owner-1', title: 'Shop', kind: 'channel', projectId: SHOP.id, messages: [], createdAt: 't', updatedAt: 't' })
await sockets!.open()

function Page() {
  useProjectPresence(SHOP.id)
  const typing = useTypingStore((state) => state.typing)
  return <><ProjectMembers projectId={SHOP.id} /><p data-testid="line">{typingSaid(typing)}</p></>
}

function MessageBox() {
  const [writing, setWriting] = useState(false)
  useSayTyping('channel-p-shop', writing)
  return <button onClick={() => setWriting(!writing)}>write or stop</button>
}

const hereNow = () => {
  const list = screen.queryByRole('list', { name: 'Here now' })
  return list && within(list).queryByText('owner@koala.test')
}
const heard = (event: string): Promise<unknown> => new Promise((done) => { getSocket().once(event, done) })

describe('having a project open, over the page\'s own socket', () => {
  it('uses the names and shapes the backend does', () => {
    expect([PROJECT_OPEN, PROJECT_LEFT, SAY_TYPING, HERE_CHANGED, TYPING]).toEqual([backendPresence.PROJECT_OPEN, backendPresence.PROJECT_LEFT, backendPresence.SAY_TYPING, backendPresence.HERE_CHANGED, backendPresence.TYPING])
    const typing: TypingIn = { conversationId: 'c', personId: 'p', email: 'e' } satisfies backendPresence.TypingIn
    expect(typing.conversationId).toBe('c')
  })

  it('shows its person here, comes back after a dropped connection, and leaves with the page', async () => {
    const { page, on } = openPage(<Page />, { followsSocket: false })
    expect((await on(hereNow, asItOpens))?.textContent).toBe('owner@koala.test')
    const gone = heard('disconnect')
    site!.io.disconnectSockets()
    await gone
    await heard(HERE_CHANGED)
    expect([...site!.presence.here(SHOP.id)]).toEqual(['owner-1'])
    const left = heard(HERE_CHANGED)
    page.unmount()
    await left
    expect([...site!.presence.here(SHOP.id)]).toEqual([])
    expect((await backend.db.projects.getVisits(SHOP.id)).map((visit) => visit.ownerId)).toEqual(['owner-1'])
  })

  it('shows who is typing as it is said, and nothing once they stop', async () => {
    const { page, on } = openPage(<Page />, { followsSocket: true })
    await on(hereNow, asItOpens)
    const hears = new Map<string, (said: unknown) => void>()
    const bo = site!.presence.page({
      id: 'bos-page', email: 'bo@koala.test',
      principal: () => ({ kind: 'person', id: 'bo', claims: [{ role: 'person' }, { role: 'collaborator', project: SHOP.id }] }),
      on: (event, hear) => { hears.set(event, hear) }, say: () => undefined, cutOff: () => undefined,
    })
    const says = async (event: string, said: unknown) => { hears.get(event)!(said); await bo.settled() }
    const line = (words: string) => () => (screen.getByTestId('line').textContent === words ? screen.getByTestId('line') : null)
    await on(line('bo@koala.test is typing…'), () => says(SAY_TYPING, { conversationId: 'channel-p-shop', typing: true }))
    expect(useTypingStore.getState().typing).toEqual([{ conversationId: 'channel-p-shop', personId: 'bo', email: 'bo@koala.test' }])
    await on(line(''), () => says(SAY_TYPING, { conversationId: 'channel-p-shop', typing: false }))
    expect(useTypingStore.getState().typing).toEqual([])
    page.unmount()
  })

  it('tells Koala its own person is typing as they write in the message box, and that they stopped', async () => {
    const { page, on } = openPage(<><Page /><MessageBox /></>, { followsSocket: true })
    await on(hereNow, asItOpens)
    const line = (words: string) => () => (screen.getByTestId('line').textContent === words ? screen.getByTestId('line') : null)
    const writes = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'write or stop' }))
      const answered = heard(TYPING)
      sayNow(PROJECT_OPEN, { projectId: SHOP.id })
      await answered
    }
    await on(line('owner@koala.test is typing…'), writes)
    expect(useTypingStore.getState().typing).toEqual([{ conversationId: 'channel-p-shop', personId: 'owner-1', email: 'owner@koala.test' }])
    await on(line(''), writes)
    page.unmount()
  })
})
