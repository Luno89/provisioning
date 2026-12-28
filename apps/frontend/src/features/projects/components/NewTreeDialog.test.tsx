import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import NewTreeDialog from './NewTreeDialog.js'
import * as groveApi from '../api/grove.js'
import type { TreeType } from '../types/grove.js'

vi.mock('../api/grove', async (importOriginal) => ({
  ...(await importOriginal<typeof groveApi>()),
  listTreeTypes: vi.fn(),
  createTree: vi.fn(),
  getTreeTypeDescription: vi.fn().mockResolvedValue('Freeform project (type-1): no assumptions'),
  patchBranch: vi.fn(),
  patchTree: vi.fn(),
}))

const TYPES: TreeType[] = [
  { id: 'type-1', label: 'Freeform project', summary: 'no assumptions', doneMeans: 'whatever the plan says', produces: 'service', language: 'base', files: [] },
  { id: 'type-2', label: 'Research paper', summary: 'a written answer', doneMeans: 'every claim cited', produces: 'artefact', language: 'base', files: [] },
]

function renderDialog(props: Partial<Parameters<typeof NewTreeDialog>[0]> = {}, types: TreeType[] = TYPES) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onClose = vi.fn()
  const onCreated = vi.fn()
  vi.mocked(groveApi.listTreeTypes).mockResolvedValue(types)
  render(
    <QueryClientProvider client={qc}>
      <NewTreeDialog onClose={onClose} onCreated={onCreated} {...props} />
    </QueryClientProvider>,
  )
  return { onClose, onCreated }
}

describe('NewTreeDialog — plain creation', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('creates a tree with the picked type and calls onCreated with its id, no promotion calls', async () => {
    vi.mocked(groveApi.createTree).mockResolvedValue({ id: 'tree-1' })
    const { onCreated } = renderDialog()

    fireEvent.change(screen.getByPlaceholderText('Koala API'), { target: { value: 'My Tree' } })
    fireEvent.click(await screen.findByText('Freeform project'))
    fireEvent.click(screen.getByRole('button', { name: /create/i }))

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('tree-1'))
  });

  it('says the Koala could not read the types rather than offering none, and offers them once it answers again', async () => {
    vi.mocked(groveApi.listTreeTypes).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockResolvedValue(TYPES)
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NewTreeDialog onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    )
    const failure = await screen.findByRole('alert')
    expect(failure).toHaveTextContent('Koala could not read its tree types: Request failed with status code 500')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Freeform project')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  });

  it('disables Create until a type is picked', async () => {
    renderDialog()
    await screen.findByText('Freeform project')
    expect(screen.getByRole('button', { name: /create/i })).toBeDisabled()
  });

  it('says a service type gets a project that builds and deploys, and an answer type none', async () => {
    renderDialog()
    fireEvent.click(await screen.findByText('Freeform project'))
    expect(screen.getByText(/gets a project of its own: a repository whose every push builds and deploys to your cluster/)).toBeInTheDocument()
    fireEvent.click(screen.getByText('Research paper'))
    expect(screen.getByText(/gets no project: nothing is built or deployed/)).toBeInTheDocument()
  });
});

describe('NewTreeDialog — a type with versions', () => {
  beforeEach(() => { vi.clearAllMocks() })
  const ODOO: TreeType = { id: 'odoo-addons', label: 'Odoo addons', summary: 'modules', doneMeans: 'installs', produces: 'service', language: 'odoo-20', files: [], versions: { of: 'Odoo', choices: [{ version: '20', language: 'odoo-20' }, { version: '18', language: 'odoo' }], default: '20' } }

  it('starts on the type\'s default version and sends the one picked', async () => {
    vi.mocked(groveApi.createTree).mockResolvedValue({ id: 'tree-2' })
    renderDialog({}, [...TYPES, ODOO])
    fireEvent.change(screen.getByPlaceholderText('Koala API'), { target: { value: 'Shop' } })
    fireEvent.click(await screen.findByText('Odoo addons'))

    expect(screen.getByRole('radio', { name: 'Odoo 20 (default)' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('radio', { name: 'Odoo 18' }))
    fireEvent.click(screen.getByRole('button', { name: /create/i }))
    await waitFor(() => expect(groveApi.createTree).toHaveBeenCalledWith({ name: 'Shop', type: 'odoo-addons', goal: '', version: '18' }))
  })

  it('offers no version for a type without versions, and sends none', async () => {
    vi.mocked(groveApi.createTree).mockResolvedValue({ id: 'tree-3' })
    renderDialog({}, [...TYPES, ODOO])
    fireEvent.change(screen.getByPlaceholderText('Koala API'), { target: { value: 'Paper' } })
    fireEvent.click(await screen.findByText('Research paper'))
    expect(screen.queryByRole('radiogroup')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /create/i }))
    await waitFor(() => expect(groveApi.createTree).toHaveBeenCalledWith({ name: 'Paper', type: 'type-2', goal: '' }))
  })
})
