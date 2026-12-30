import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AppCatalogue } from './AppCatalogue'
import { api } from '../../../api/client'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get'))

const get = vi.mocked(api.get)

const setup = () => {
  const onBack = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AppCatalogue onBack={onBack} />
    </QueryClientProvider>,
  )
  return { onBack, user: userEvent.setup() }
}

beforeEach(() => {
  vi.resetAllMocks()
  get.mockResolvedValue({ data: [] })
})

describe('the catalogue of apps to add', () => {
  it('shows every app as a tile under what it is for, each opening its own form', () => {
    setup()
    expect(screen.getByRole('heading', { level: 1, name: 'Add an app' })).toBeInTheDocument()
    const household = screen.getByRole('region', { name: 'For the household' })
    expect(within(household).getByRole('link', { name: /Immich/ })).toHaveAttribute('href', '#/apps/new/immich')
    expect(within(household).getByRole('link', { name: /Immich/ })).toHaveTextContent('Photo and video backup')
    expect(within(screen.getByRole('region', { name: 'For work' })).getByRole('link', { name: /Odoo/ })).toHaveAttribute('href', '#/apps/new/odoo')
    expect(within(screen.getByRole('region', { name: 'Models and what agents use' })).getByRole('link', { name: /^vLLM/ })).toHaveAttribute('href', '#/apps/new/vllm')
    expect(screen.getAllByRole('link')).toHaveLength(21)
  })

  it('adds what the person\'s own catalogue offers beside them, and has no such group without any', async () => {
    get.mockResolvedValue({ data: [{ id: 'odoo', label: 'Odoo ERP' }, { id: 'gitea', label: 'Gitea', deploysFromSpec: true }] })
    setup()
    expect(screen.queryByRole('region', { name: 'Also in your catalogue' })).toBeNull()
    const yours = await screen.findByRole('region', { name: 'Also in your catalogue' })
    expect(within(yours).getByRole('link', { name: /Gitea/ })).toHaveAttribute('href', '#/apps/new/gitea')
    expect(screen.getAllByRole('link')).toHaveLength(22)
  })

  it('says the catalogue could not be read, rather than showing a shorter one as whole', async () => {
    get.mockRejectedValue(new Error('Request failed with status code 502'))
    setup()
    expect(await screen.findByRole('alert')).toHaveTextContent('app catalogue')
  })

  it('goes back to the apps on asking', async () => {
    const { onBack, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Back to Apps' }))
    expect(onBack).toHaveBeenCalled()
  })
})
