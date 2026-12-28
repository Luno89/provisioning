import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { api } from '../../../api/client'
import * as infrastructureApi from '../../infrastructure/api/infrastructure'
import type { InfrastructureOverview } from '../../infrastructure/api/infrastructure'
import type { Cluster } from '../../infrastructure'
import { useShellStore } from '../../platform/stores/shell'
import type { Deployment } from '../types/deployment'
import { AppsPage } from './AppsPage'

vi.mock('../../infrastructure/api/infrastructure', async (orig) => ({
  ...(await orig<typeof infrastructureApi>()),
  getInfrastructure: vi.fn(),
}))

const clusters = [
  { id: 'machine-koala', name: 'machine-koala', machineId: 'machine-koala', status: 'healthy' },
  { id: 'c2', name: 'edge', machineId: 'edge', status: 'healthy' },
] as Cluster[]

const deployments = [
  { id: 'books', name: 'Books', appType: 'audiobookshelf', clusterId: 'machine-koala', status: 'running', url: 'http://books.local', listing: { checked: true, onCluster: true } },
  { id: 'shop', name: 'Shop', appType: 'odoo', clusterId: 'machine-koala', status: 'running', listing: { checked: true, onCluster: false } },
  { id: 'new', name: 'New', appType: 'wordpress', clusterId: 'c2', status: 'deploying', listing: { checked: false, why: 'edge is stopped until something runs on it' } },
] as unknown as Deployment[]

const health = {
  monitoring: {
    apps: [
      { id: 'shop', name: 'Shop', clusterId: 'machine-koala', clusterName: 'machine-koala', state: 'down', reasons: ['it does not answer'], numbers: { uptimeDay: 0.5 } },
      { id: 'books', name: 'Books', clusterId: 'machine-koala', clusterName: 'machine-koala', state: 'ok', reasons: [], numbers: { uptimeDay: 1, responseSeconds: 0.2, requestsPerSecond: 3 }, memoryShare: 0.1, cpuShare: 0.02 },
    ],
  },
} as unknown as InfrastructureOverview

const show = (given: { deployments?: Deployment[]; clusters?: Cluster[]; read?: boolean } = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <AppsPage deployments={given.deployments ?? deployments} clusters={given.clusters ?? clusters} read={given.read ?? true} />
  </QueryClientProvider>,
)

const tiles = async (first: string) => {
  await waitFor(() => expect(screen.getAllByTestId('app-row')[0]).toHaveTextContent(first))
  return screen.getAllByTestId('app-row')
}

describe('the Apps page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useShellStore.setState({ confirmDestroy: null, user: null })
    vi.mocked(infrastructureApi.getInfrastructure).mockResolvedValue(health)
  })

  it('is a page of its own, with the way to add an app at its top', () => {
    show()
    expect(screen.getByRole('heading', { level: 1, name: 'Apps' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Add an app' })).toHaveAttribute('href', '#/apps/new')
  })

  it('shows every app as a tile with its health, opens each app\'s own page, and removes each', async () => {
    show()
    const rows = await tiles('Shop')
    expect(rows.map((row) => within(row).getAllByRole('link')[0]?.textContent)).toEqual(['Shop', 'Books', 'New'])
    expect(rows.map((row) => within(row).getAllByRole('link')[0]?.getAttribute('href'))).toEqual(['#/apps/shop', '#/apps/books', '#/apps/new'])
    expect(rows[1]).toHaveTextContent('200 ms')
    expect(rows[1]).toHaveTextContent('3.0/s')
    expect(rows[1]).toHaveTextContent('machine-koala')
    expect(within(rows[1]!).getByRole('link', { name: /Open/ })).toHaveAttribute('href', 'http://books.local')
    expect(rows[2]).toHaveTextContent('deploying')
    expect(within(rows[0]!).getByTestId('app-not-on-cluster')).toHaveTextContent('Not on its cluster: nothing of it runs there. Destroy it or deploy it again.')
    expect(within(rows[1]!).queryByTestId('app-not-on-cluster')).toBeNull()
    expect(within(rows[1]!).queryByTestId('app-not-checked')).toBeNull()
    expect(within(rows[2]!).getByTestId('app-not-checked')).toHaveTextContent('Not checked just now, so this may be out of date: edge is stopped until something runs on it')
    expect(within(rows[1]!).getByRole('link', { name: 'Manage Books' })).toHaveAttribute('href', '#/apps/books')
    fireEvent.click(within(rows[2]!).getByRole('button', { name: 'Destroy New' }))
    expect(useShellStore.getState().confirmDestroy).toEqual({ type: 'app', id: 'new', name: 'New', isAbort: true })
    fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Destroy Books' }))
    expect(useShellStore.getState().confirmDestroy).toEqual({ type: 'app', id: 'books', name: 'Books', isAbort: false })
  })

  it('shows each app\'s own status and, beside it, what its monitoring says, each under its own name, never one in place of the other', async () => {
    show()
    const [shop, books, fresh] = await tiles('Shop')
    expect(within(shop!).getAllByRole('term').map((term) => term.textContent).slice(0, 2)).toEqual(['Status', 'Health'])
    expect(within(shop!).getByTestId('app-status')).toHaveTextContent(/^running$/)
    expect(within(shop!).getByTestId('app-health')).toHaveTextContent(/^Downit does not answer$/)
    expect(within(books!).getByTestId('app-status')).toHaveTextContent(/^running$/)
    expect(within(books!).getByTestId('app-health')).toHaveTextContent(/^Healthy$/)
    expect(within(fresh!).getByTestId('app-status')).toHaveTextContent(/^deploying$/)
    expect(within(fresh!).getByTestId('app-health')).toHaveTextContent(/^Not checked yet$/)
  })

  it('links an app put on the internet to the address it is at', async () => {
    show({ deployments: [{ id: 'books', name: 'Books', appType: 'audiobookshelf', clusterId: 'machine-koala', status: 'running', isExposed: true, exposureUrl: 'https://books.example.com', exposurePath: '/library', listing: { checked: true, onCluster: true } }] as unknown as Deployment[] })
    const row = await screen.findByTestId('app-row')
    expect(within(row).getByRole('link', { name: 'https://books.example.com/library' })).toHaveAttribute('href', 'https://books.example.com/library')
  })

  it('says an app being deployed to a machine that is offline waits for that machine by name', async () => {
    show({
      clusters: [{ id: 'c2', name: 'edge', machineId: 'edge', status: 'offline' }] as Cluster[],
      deployments: [{ id: 'new', name: 'New', appType: 'vllm', clusterId: 'c2', status: 'deploying', waitsFor: { machine: 'edge' }, listing: { checked: false, why: 'edge is offline; what needs it waits for it to come online' } }] as unknown as Deployment[],
    })
    await tiles('New')
    expect(screen.getByTestId('app-waits-for-machine')).toHaveTextContent('The deploy waits for edge to come online. It goes on when edge connects.')
  })

  it('says why an app failed, on its tile', async () => {
    show({ deployments: [{ id: 'shop', name: 'Shop', appType: 'odoo', clusterId: 'machine-koala', status: 'failed', failure: 'the image could not be pulled' }] as unknown as Deployment[] })
    await tiles('Shop')
    expect(screen.getByTestId('app-failure')).toHaveTextContent('the image could not be pulled')
  })

  it('says there are none yet once they are read, and that they are being read until then', () => {
    const shown = show({ deployments: [], read: false })
    expect(screen.getByRole('status')).toHaveTextContent('Reading your apps…')
    expect(screen.queryByText(/You have no apps yet/)).toBeNull()
    shown.unmount()
    show({ deployments: [] })
    expect(screen.getByText('You have no apps yet. Add one, or ask Koala.')).toBeInTheDocument()
  })

  it('says the apps\' health could not be read, rather than that none was checked', async () => {
    vi.mocked(infrastructureApi.getInfrastructure).mockRejectedValue(new Error('Request failed with status code 502'))
    show()
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its apps\' health: Request failed with status code 502')
    expect(screen.queryByText('Not checked yet')).toBeNull()
  })

  describe('an app whose deploy Koala refused', () => {
    afterEach(() => { vi.restoreAllMocks() })
    const refusedDeploy = (can: string[]) => ({
      deployments: [{ id: 'shop', name: 'Shop', appType: 'odoo', clusterId: 'machine-koala', status: 'deploying', can, asked: { action: 'app-deploy', generation: 1, at: 'then', refused: { why: 'the cluster worker is not set up', at: 'then' } } }] as unknown as Deployment[],
    })
    const ask = async () => { await tiles('Shop'); return screen.getByTestId('app-ask') }

    it('says why, and asks for it again when the person who may run it asks', async () => {
      const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} })
      show(refusedDeploy(['run']))
      const said = await ask()
      expect(said).toHaveTextContent('The deploy was refused: the cluster worker is not set up. Withdraw it, or ask again once that is put right.')
      fireEvent.click(within(said).getByRole('button', { name: 'Ask again' }))
      await waitFor(() => expect(post).toHaveBeenCalledWith('/deployments/shop/ask'))
    })

    it('withdraws it when the person who may run it asks', async () => {
      const remove = vi.spyOn(api, 'delete').mockResolvedValue({ data: { withdrawn: true } })
      show(refusedDeploy(['run']))
      fireEvent.click(within(await ask()).getByRole('button', { name: 'Withdraw it' }))
      await waitFor(() => expect(remove).toHaveBeenCalledWith('/deployments/shop/ask'))
    })

    it('says why when Koala would not withdraw it', async () => {
      const remove = vi.spyOn(api, 'delete').mockRejectedValue(Object.assign(new Error('Request failed with status code 409'), { response: { status: 409, data: { error: 'Shop has nothing asked that has not started' } } }))
      show(refusedDeploy(['run']))
      fireEvent.click(within(await ask()).getByRole('button', { name: 'Withdraw it' }))
      expect(await within(screen.getByTestId('app-ask')).findByText('Shop has nothing asked that has not started')).toBeInTheDocument()
      expect(remove).toHaveBeenCalledWith('/deployments/shop/ask')
    })

    it('says why when Koala would not take it again', async () => {
      vi.spyOn(api, 'post').mockRejectedValue(Object.assign(new Error('Request failed with status code 409'), { response: { status: 409, data: { error: 'Shop has nothing refused to ask again' } } }))
      show(refusedDeploy(['run']))
      fireEvent.click(within(await ask()).getByRole('button', { name: 'Ask again' }))
      expect(await within(screen.getByTestId('app-ask')).findByText('Shop has nothing refused to ask again')).toBeInTheDocument()
    })

    it('offers neither to someone who may not run it', async () => {
      show(refusedDeploy([]))
      const said = await ask()
      expect(said).toHaveTextContent('The deploy was refused: the cluster worker is not set up.')
      expect(within(said).queryByRole('button')).toBeNull()
    })
  })
})
