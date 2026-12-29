import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, getConfig, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory } from '@tanstack/react-router'
import type { AxiosError } from 'axios'
import App from '../App'
import { createProvisioningRouter } from './router'
import { api } from '../api/client'
import { startBackend } from '../test/backend/site'
import { mountEngine, type EngineSite } from '../test/backend/engine'
import { projectsOf, releasesOf } from '../test/backend/projects'
import { identityRouter } from '../../../backend/src/instances/routes/identity'
import type { ProjectMetadata } from '../../../backend/src/platform/lib/types'
import { storedFilesOnMinio } from '../test/backend/files'
import { filesRouter } from '../../../backend/src/files/routes/files'
import { FileService } from '../../../backend/src/files/services/FileService'
import { projectReachIn } from '../../../backend/src/projects/lib/project-reach'
import { COLLABORATOR_ROLE } from '../../../backend/src/platform/lib/permissions'

let engine: EngineSite = { started: [] }
const backend = await startBackend(async (site) => {
  site.api.use('/identity', identityRouter({ servesTenants: true }))
  const files = new FileService({ files: await storedFilesOnMinio(site.db), shares: site.db.files })
  engine = mountEngine(site, files)
  site.api.use('/files', filesRouter({ files, projectReach: projectReachIn(site.db.projects), getOwnedConversation: (ownerId, id) => site.db.engine.getConversation(ownerId, id), picture: async () => ({ ok: false, status: 400, why: 'no picture is fetched here' }) }))
  const projects = await projectsOf(site, { attachable: (ownerId, fileId) => files.attachable(ownerId, fileId) })
  await projects.root.ownerIs({ id: 'owner-1', email: 'ann@example.com' })
  releasesOf(site, projects)
}, { role: 'instance' })

const SHOP = { id: 'p-shop', name: 'Shop' }
const shop: ProjectMetadata = { ...SHOP, ownerId: 'owner-1', appType: 'gitapp', roles: [COLLABORATOR_ROLE], createdAt: new Date().toISOString() }
await backend.db.projects.saveProject(shop)
await backend.db.projects.saveTree({ id: 't-shop', ownerId: 'owner-1', name: 'Shop', type: 'api-service', projectIds: [SHOP.id], createdAt: 't', updatedAt: 't' })
await backend.db.projects.saveBranch({ id: 'b-checkout', ownerId: 'owner-1', treeId: 't-shop', title: 'Checkout', createdAt: 't', updatedAt: 't' })
await backend.db.projects.saveLeaf({ id: 'l-pay', ownerId: 'owner-1', branchId: 'b-checkout', title: 'Pay by card', status: 'pending', createdAt: 't', updatedAt: 't' })
await backend.db.accounts.saveUser({ id: 'owner-1', email: 'ann@example.com', emailVerified: true, twoFactorEnabled: false, createdAt: 't' } as never)
await backend.db.engine.saveConversation({ id: `channel-${SHOP.id}`, ownerId: 'owner-1', title: SHOP.name, kind: 'channel', projectId: SHOP.id, messages: [{ role: 'user', author: { kind: 'person', id: 'owner-1' }, content: 'Checkout goes live Friday', at: '2026-12-19T09:00:00.000Z' }], createdAt: 't', updatedAt: 't' })
const bo = await backend.signInOn(SHOP, 'bo@example.com')

const refused: string[] = []
const unanswered: string[] = []
const hearsUnanswered = new Set<() => void>()
api.interceptors.response.use(undefined, (err: AxiosError) => {
  const asked = `${err.config?.method?.toUpperCase()} ${err.config?.url}`
  if (err.response?.status === 403) refused.push(`${asked}: ${JSON.stringify(err.response.data)}`)
  if (!err.response || err.response.status >= 500) {
    unanswered.push(`${asked}: ${err.response ? `${err.response.status} ${JSON.stringify(err.response.data)}` : err.message}`)
    hearsUnanswered.forEach((hear) => hear())
  }
  throw err
})

const leftUnanswered = (): Error | undefined =>
  (unanswered.length > 0 ? new Error(`the page will not show what this waits for; the Koala could not answer ${unanswered.join('; ')}`) : undefined)

const answerTo = (method: string, url: string): Promise<{ status: number; body: unknown }> => new Promise((done) => {
  const seen = (config: { method?: string | undefined; url?: string | undefined } | undefined, status: number, body: unknown): void => {
    if (config?.method !== method || config.url !== url) return
    api.interceptors.response.eject(watch)
    done({ status, body })
  }
  const watch = api.interceptors.response.use((res) => {
    seen(res.config, res.status, res.data)
    return res
  }, (err: AxiosError) => {
    seen(err.config, err.response?.status ?? 0, err.response?.data ?? err.message)
    throw err
  })
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  window.history.replaceState(null, '', '/')
  refused.splice(0)
  unanswered.splice(0)
})

const quiet = (client: QueryClient): Promise<void> => new Promise((done, failed) => {
  const finish = (err?: Error) => {
    stop()
    hearsUnanswered.delete(look)
    if (err) failed(err)
    else done()
  }
  const look = () => {
    const cannot = leftUnanswered()
    if (cannot) return finish(cannot)
    if (client.isFetching() !== 0 || client.isMutating() !== 0) return
    finish()
  }
  const stop = client.getQueryCache().subscribe(look)
  hearsUnanswered.add(look)
  look()
})

const GIVEN_UP = ['could not', 'There is nothing here', 'only for this Koala\'s owner']

const showing = (ready: () => HTMLElement | null): Promise<void> => new Promise((done, failed) => {
  const finish = (err?: Error) => {
    watch.disconnect()
    hearsUnanswered.delete(look)
    if (err) failed(err)
    else done()
  }
  const look = () => {
    let found: HTMLElement | null
    try {
      found = ready()
    } catch (err) {
      finish(err as Error)
      return
    }
    if (found) {
      finish()
      return
    }
    const cannot = leftUnanswered()
    if (cannot) {
      finish(cannot)
      return
    }
    const text = document.body.textContent ?? ''
    const alert = document.body.querySelector('[role="alert"]')
    if (alert || GIVEN_UP.some((words) => text.includes(words))) finish(new Error(`the page will not show what this waits for; it shows ${JSON.stringify(text.slice(0, 2000))}`))
  }
  const watch = new MutationObserver(look)
  watch.observe(document.body, { childList: true, subtree: true, characterData: true })
  hearsUnanswered.add(look)
  look()
})

const opened = async (path: string, ready: () => HTMLElement | null): Promise<void> => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createProvisioningRouter(createMemoryHistory({ initialEntries: [path] }))
  render(<QueryClientProvider client={client}><App router={router} /></QueryClientProvider>)
  await getConfig().asyncWrapper(() => showing(ready))
  await getConfig().asyncWrapper(() => quiet(client))
}

describe('the pages of someone the owner put on one project', () => {
  it('open the project\'s talk, its board and who is on it, asking the Koala nothing it refuses them', async () => {
    await opened(`/projects/${SHOP.id}`, () => (screen.queryByTestId('project-talk') && screen.queryByTestId('project-channel') && screen.queryByTestId('project-members')?.querySelector('li') ? screen.getByTestId('project-talk') : null))
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Talk', 'Board', 'Files', 'People'])
    expect(refused).toEqual([])
    cleanup()
    await opened(`/projects/${SHOP.id}/board`, () => screen.queryByTestId('project-board'))
    expect(refused).toEqual([])
    cleanup()
    await opened(`/projects/${SHOP.id}/people`, () => screen.queryByTestId('own-abilities'))
    expect(screen.queryByLabelText('Email address to invite')).toBeNull()
    expect(refused).toEqual([])
  })

  it('start another chat in the project, kept with its owner as one of the project\'s rooms', async () => {
    await opened(`/projects/${SHOP.id}`, () => screen.queryByRole('button', { name: '+ New chat' }))
    fireEvent.click(screen.getByRole('button', { name: '+ New chat' }))
    await getConfig().asyncWrapper(() => showing(() => screen.queryByRole('button', { name: 'New chat', current: 'page' })))
    const started = (await backend.db.engine.getConversations()).filter((chat) => chat.projectId === SHOP.id && chat.kind === undefined)
    expect(started).toMatchObject([{ ownerId: 'owner-1', title: 'New chat', messages: [] }])
    expect(refused).toEqual([])
  })

  it('show who wrote the owner\'s message in the channel, and post theirs there as themselves', async () => {
    await opened(`/projects/${SHOP.id}`, () => screen.queryByText('Checkout goes live Friday'))
    expect(within(screen.getByTestId('project-channel')).queryByText('ann@example.com')).not.toBeNull()
    const box = screen.getByPlaceholderText('Post to the channel — start with @koala to ask Koala')
    fireEvent.change(box, { target: { value: 'The card form looks right' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await getConfig().asyncWrapper(() => showing(() => screen.queryByText('The card form looks right')))
    expect((await backend.db.engine.getConversation('owner-1', `channel-${SHOP.id}`))?.messages.at(-1)).toMatchObject({ author: { kind: 'person', id: bo.id }, content: 'The card form looks right' })
    expect(refused).toEqual([])
  })

  it('attach a file to their message, kept in the project\'s own files', async () => {
    await opened(`/projects/${SHOP.id}`, () => screen.queryByText('Checkout goes live Friday'))
    fireEvent.change(screen.getByLabelText('Files to attach'), { target: { files: [new File(['card form notes'], 'notes.txt', { type: 'text/plain' })] } })
    await getConfig().asyncWrapper(() => showing(() => {
      const chip = screen.queryByRole('button', { name: 'Remove notes.txt' })?.parentElement ?? null
      if (chip?.textContent?.includes('failed')) throw new Error(`notes.txt was not attached: ${chip.title}`)
      return chip && !chip.textContent?.includes('%') ? chip : null
    }))
    fireEvent.change(screen.getByPlaceholderText('Post to the channel — start with @koala to ask Koala'), { target: { value: 'My notes' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await getConfig().asyncWrapper(() => showing(() => screen.queryByText('My notes')))
    expect((await backend.db.engine.getConversation('owner-1', `channel-${SHOP.id}`))?.messages.at(-1)).toMatchObject({ author: { id: bo.id }, attachments: [{ name: 'notes.txt', project: { id: SHOP.id } }] })
    expect(refused).toEqual([])
  })

  it('ask Koala in the channel with a file attached, the run started as theirs and kept to the project', async () => {
    await opened(`/projects/${SHOP.id}`, () => screen.queryByText('Checkout goes live Friday'))
    fireEvent.change(screen.getByLabelText('Files to attach'), { target: { files: [new File(['card form notes'], 'asked.txt', { type: 'text/plain' })] } })
    await getConfig().asyncWrapper(() => showing(() => {
      const chip = screen.queryByRole('button', { name: 'Remove asked.txt' })?.parentElement ?? null
      if (chip?.textContent?.includes('failed')) throw new Error(`asked.txt was not attached: ${chip.title}`)
      return chip && !chip.textContent?.includes('%') ? chip : null
    }))
    const before = engine.started.length
    const runStarted = answerTo('post', '/engine/runs')
    fireEvent.change(screen.getByPlaceholderText('Post to the channel — start with @koala to ask Koala'), { target: { value: '@koala does the card form match these notes?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await getConfig().asyncWrapper(() => runStarted)
    const started = await runStarted
    expect(started.status, JSON.stringify(started.body)).toBe(201)
    expect(engine.started.slice(before)).toEqual([expect.objectContaining({ workflowType: 'AgentRunWorkflow', owner: 'owner-1' })])
    expect(engine.started.at(-1)?.args[0]).toMatchObject({ ticket: { ownerId: 'owner-1', projectId: SHOP.id, keptTo: SHOP.id, conversationId: `channel-${SHOP.id}` } })
    const asked = (await backend.db.engine.getConversation('owner-1', `channel-${SHOP.id}`))?.messages.filter((message) => message.role === 'user').at(-1)
    expect(asked).toMatchObject({ author: { kind: 'person', id: bo.id }, attachments: [{ name: 'asked.txt', project: { id: SHOP.id } }] })
    expect(refused).toEqual([])
  })

  it('list the projects they are on asking the Koala nothing it refuses them', async () => {
    await opened('/projects', () => (screen.queryByText('Loading projects…') ? null : screen.queryByRole('heading', { level: 2, name: 'Projects' })))
    expect(refused).toEqual([])
  })
})
