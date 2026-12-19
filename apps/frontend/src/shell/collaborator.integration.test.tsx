import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, getConfig, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory } from '@tanstack/react-router'
import type { AxiosError } from 'axios'
import App from '../App'
import { createProvisioningRouter } from './router'
import { api } from '../api/client'
import { startBackend } from '../test/backend/site'
import { projectsOf, releasesOf } from '../test/backend/projects'
import { identityRouter } from '../../../backend/src/instances/routes/identity'
import type { ProjectMetadata } from '../../../backend/src/platform/lib/types'

const backend = await startBackend(async (site) => {
  site.api.use('/identity', identityRouter({ servesTenants: true }))
  releasesOf(site, await projectsOf(site))
}, { role: 'instance' })

const SHOP = { id: 'p-shop', name: 'Shop' }
await backend.db.projects.saveProject({ ...SHOP, ownerId: 'owner-1', createdAt: new Date().toISOString() } as ProjectMetadata)
await backend.db.projects.saveTree({ id: 't-shop', ownerId: 'owner-1', name: 'Shop', type: 'api-service', projectIds: [SHOP.id], createdAt: 't', updatedAt: 't' })
await backend.db.projects.saveBranch({ id: 'b-checkout', ownerId: 'owner-1', treeId: 't-shop', title: 'Checkout', createdAt: 't', updatedAt: 't' })
await backend.db.projects.saveLeaf({ id: 'l-pay', ownerId: 'owner-1', branchId: 'b-checkout', title: 'Pay by card', status: 'pending', createdAt: 't', updatedAt: 't' })
await backend.signInOn(SHOP, 'bo@example.com')

const refused: string[] = []
api.interceptors.response.use(undefined, (err: AxiosError) => {
  if (err.response?.status === 403) refused.push(`${err.config?.method?.toUpperCase()} ${err.config?.url}: ${JSON.stringify(err.response.data)}`)
  throw err
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  window.history.replaceState(null, '', '/')
  refused.splice(0)
})

const quiet = (client: QueryClient): Promise<void> => new Promise((done) => {
  const look = () => {
    if (client.isFetching() !== 0 || client.isMutating() !== 0) return
    stop()
    done()
  }
  const stop = client.getQueryCache().subscribe(look)
  look()
})

const GIVEN_UP = ['could not', 'There is nothing here', 'only for this Koala\'s owner']

const showing = (ready: () => HTMLElement | null): Promise<void> => new Promise((done, failed) => {
  const look = () => {
    let found: HTMLElement | null
    try {
      found = ready()
    } catch (err) {
      watch.disconnect()
      failed(err as Error)
      return
    }
    if (found) {
      watch.disconnect()
      done()
      return
    }
    const text = document.body.textContent ?? ''
    const alert = document.body.querySelector('[role="alert"]')
    if (alert || GIVEN_UP.some((words) => text.includes(words))) {
      watch.disconnect()
      failed(new Error(`the page will not show what this waits for; it shows ${JSON.stringify(text.slice(0, 2000))}`))
    }
  }
  const watch = new MutationObserver(look)
  watch.observe(document.body, { childList: true, subtree: true, characterData: true })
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
  it('open the project\'s board asking the Koala nothing it refuses them', async () => {
    await opened(`/projects/project/${SHOP.id}`, () => (screen.queryByTestId('project-board') && screen.queryByTestId('project-channel')))
    expect(refused).toEqual([])
  })

  it('list the projects they are on asking the Koala nothing it refuses them', async () => {
    await opened('/projects', () => (screen.queryByText('Loading projects…') ? null : screen.queryByRole('heading', { level: 2, name: 'Projects' })))
    expect(refused).toEqual([])
  })
})
