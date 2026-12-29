import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NewProject } from './index'
import * as groveApi from '../../api/grove'
import * as peopleApi from '../../api/people'
import * as roomsApi from '../../api/project-channel'
import * as engineApi from '../../../engine/api/engine'
import type { TreeType } from '../../types/grove'

vi.mock('../../api/grove', async (importOriginal) => ({
  ...(await importOriginal<typeof groveApi>()),
  listTreeTypes: vi.fn(),
  createTree: vi.fn(),
  askAlone: vi.fn(),
  getTreeTypeDescription: vi.fn().mockResolvedValue('Freeform project (type-1): no assumptions'),
}))
vi.mock('../../api/people', async (importOriginal) => ({ ...(await importOriginal<typeof peopleApi>()), inviteToProject: vi.fn() }))
vi.mock('../../api/project-channel', async (importOriginal) => ({ ...(await importOriginal<typeof roomsApi>()), getProjectRooms: vi.fn() }))
vi.mock('../../../engine/api/engine', async (importOriginal) => ({ ...(await importOriginal<typeof engineApi>()), askKoalaIn: vi.fn() }))
vi.mock('./ExistingSource', () => ({ ExistingSource: () => <div data-testid="existing-source" /> }))

const TYPES: TreeType[] = [
  { id: 'type-1', label: 'Freeform project', summary: 'no assumptions', doneMeans: 'whatever the plan says', produces: 'service', language: 'base', files: [] },
  { id: 'type-2', label: 'Research paper', summary: 'a written answer', doneMeans: 'every claim cited', produces: 'artefact', language: 'base', files: [] },
]
const ODOO: TreeType = { id: 'odoo-addons', label: 'Odoo addons', summary: 'modules', doneMeans: 'installs', produces: 'service', language: 'odoo-20', files: [], versions: { of: 'Odoo', choices: [{ version: '20', language: 'odoo-20' }, { version: '18', language: 'odoo' }], default: '20' } }

const onOpen = vi.fn()
const onBack = vi.fn()

function renderPage(types: TreeType[] = TYPES) {
  vi.mocked(groveApi.listTreeTypes).mockResolvedValue(types)
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NewProject clusters={[]} onOpen={onOpen} onBack={onBack} />
    </QueryClientProvider>,
  )
}

const named = async (name: string, kind: string): Promise<void> => {
  fireEvent.change(screen.getByLabelText('Project name'), { target: { value: name } })
  fireEvent.click(await screen.findByRole('radio', { name: new RegExp(`^${kind}`) }))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(roomsApi.getProjectRooms).mockResolvedValue({ general: { id: 'channel-p1', title: 'Survey' }, chats: [] })
  vi.mocked(peopleApi.inviteToProject).mockResolvedValue({} as never)
  vi.mocked(engineApi.askKoalaIn).mockResolvedValue({ runId: 'r1' } as never)
})

describe('the New project page', () => {
  it('offers every kind of plan and a folder or repository the person already has, and makes nothing until one is picked', async () => {
    renderPage()
    expect(await screen.findByRole('heading', { name: 'New project' })).toBeInTheDocument()
    await screen.findByRole('radio', { name: /^Freeform project/ })
    expect(screen.getAllByRole('radio').map((kind) => kind.textContent)).toEqual(['Freeform projectno assumptions', 'Research papera written answer', 'A folder or repository you already haveKoala works in it where it is.'])
    expect(screen.getByRole('button', { name: 'Make the project' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Projects' }))
    expect(onBack).toHaveBeenCalled()
  })

  it('makes a project of an answer-producing kind with no repository, invites each person named and asks Koala the first message in # general, then opens it', async () => {
    vi.mocked(groveApi.createTree).mockResolvedValue({ id: 't1', projectIds: ['p1'] })
    renderPage()
    await named('Survey', 'Research paper')
    expect(screen.getByText(/It produces an answer, so its project has no repository/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('People to invite'), { target: { value: 'bo@example.com, cy@example.com\n' } })
    fireEvent.change(screen.getByLabelText('What you want'), { target: { value: 'Compare the three queues' } })
    fireEvent.click(screen.getByRole('button', { name: 'Make the project' }))
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('p1'))
    expect(groveApi.createTree).toHaveBeenCalledWith({ name: 'Survey', type: 'type-2', goal: 'Compare the three queues', asProject: true })
    expect(vi.mocked(peopleApi.inviteToProject).mock.calls).toEqual([['p1', 'bo@example.com'], ['p1', 'cy@example.com']])
    expect(engineApi.askKoalaIn).toHaveBeenCalledWith('channel-p1', 'Compare the three queues')
  })

  it('makes a project that builds an app with its repository, in the version picked, and asks Koala nothing when nothing was written', async () => {
    vi.mocked(groveApi.createTree).mockResolvedValue({ id: 't2', projectIds: ['project-t2'] })
    renderPage([...TYPES, ODOO])
    await named('Shop', 'Odoo addons')
    expect(screen.getByText(/a repository whose every push builds and deploys to your cluster/)).toBeInTheDocument()
    expect(screen.queryByLabelText(/Just for me/)).toBeNull()
    expect(screen.getByRole('radio', { name: 'Odoo 20 (default)' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('radio', { name: 'Odoo 18' }))
    fireEvent.click(screen.getByRole('button', { name: 'Make the project' }))
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('project-t2'))
    expect(groveApi.createTree).toHaveBeenCalledWith({ name: 'Shop', type: 'odoo-addons', goal: '', version: '18', asProject: true })
    expect(peopleApi.inviteToProject).not.toHaveBeenCalled()
    expect(engineApi.askKoalaIn).not.toHaveBeenCalled()
  })

  it('begins an answer-producing kind just for the person from their question alone, with no name to give, nobody to invite and no room for everyone, and opens it', async () => {
    vi.mocked(groveApi.askAlone).mockResolvedValue({ id: 't3' })
    renderPage()
    fireEvent.click(await screen.findByRole('radio', { name: /^Research paper/ }))
    fireEvent.click(screen.getByLabelText(/Just for me/))
    expect(screen.queryByLabelText('Project name')).toBeNull()
    expect(screen.queryByLabelText('People to invite')).toBeNull()
    expect(screen.getByText('Koala begins as soon as you ask, and the next page shows it working and then its result. It is kept under Work without a project.')).toBeInTheDocument()
    expect(screen.getByLabelText('What you want')).toBeRequired()
    fireEvent.change(screen.getByLabelText('What you want'), { target: { value: ' Which cache ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask Koala' }))
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('t3'))
    expect(groveApi.askAlone).toHaveBeenCalledWith({ question: 'Which cache', type: 'type-2' })
    expect(groveApi.createTree).not.toHaveBeenCalled()
    expect(roomsApi.getProjectRooms).not.toHaveBeenCalled()
    expect(engineApi.askKoalaIn).not.toHaveBeenCalled()
  })

  it('says why Koala could not begin, and keeps the question to ask again', async () => {
    vi.mocked(groveApi.askAlone).mockRejectedValue(new Error('Koala could not begin: Temporal is not reachable. Nothing was kept, so you can ask again.'))
    renderPage()
    fireEvent.click(await screen.findByRole('radio', { name: /^Research paper/ }))
    fireEvent.click(screen.getByLabelText(/Just for me/))
    fireEvent.change(screen.getByLabelText('What you want'), { target: { value: 'Which cache' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask Koala' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not begin: Temporal is not reachable. Nothing was kept, so you can ask again.')
    expect(screen.getByLabelText('What you want')).toHaveValue('Which cache')
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('names each part that failed once the project is made, keeps the project and offers to open it', async () => {
    vi.mocked(groveApi.createTree).mockResolvedValue({ id: 't1', projectIds: ['p1'] })
    vi.mocked(peopleApi.inviteToProject).mockImplementation(async (_project, email) => {
      if (email === 'cy@example.com') throw new Error('Only a Koala signed in through root has people on its projects')
      return {} as never
    })
    vi.mocked(engineApi.askKoalaIn).mockRejectedValue(new Error('no model answers'))
    renderPage()
    await named('Survey', 'Research paper')
    fireEvent.change(screen.getByLabelText('People to invite'), { target: { value: 'bo@example.com cy@example.com' } })
    fireEvent.change(screen.getByLabelText('What you want'), { target: { value: 'Compare' } })
    fireEvent.click(screen.getByRole('button', { name: 'Make the project' }))
    const made = within(await screen.findByTestId('project-made'))
    expect(made.getAllByRole('listitem').map((part) => part.textContent)).toEqual([
      'Survey was made.',
      'bo@example.com was invited.',
      'cy@example.com was not invited: Only a Koala signed in through root has people on its projects',
      'Koala was not asked your first message in # general: no model answers',
    ])
    expect(onOpen).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Make the project' })).toBeNull()
    fireEvent.click(made.getByRole('button', { name: 'Open the project' }))
    expect(onOpen).toHaveBeenCalledWith('p1')
    expect(groveApi.createTree).toHaveBeenCalledTimes(1)
  })

  it('says the plan came back with no project rather than opening it as if the people had been invited', async () => {
    vi.mocked(groveApi.createTree).mockResolvedValue({ id: 't1', projectIds: [] })
    renderPage()
    await named('Survey', 'Research paper')
    fireEvent.change(screen.getByLabelText('People to invite'), { target: { value: 'bo@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Make the project' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Survey was started as a plan, but Koala gave it no project, so nobody was invited and nothing was asked. It is listed under Work without a project.')
    expect(onOpen).not.toHaveBeenCalled()
    expect(peopleApi.inviteToProject).not.toHaveBeenCalled()
  })

  it('says why nothing was made, and leaves the form to send again', async () => {
    vi.mocked(groveApi.createTree).mockRejectedValue(new Error('The tree could not be given its project, so it was not made: Gitea is down'))
    renderPage()
    await named('Shop', 'Freeform project')
    fireEvent.click(screen.getByRole('button', { name: 'Make the project' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The tree could not be given its project, so it was not made: Gitea is down')
    expect(screen.getByRole('button', { name: 'Make the project' })).toBeEnabled()
    expect(peopleApi.inviteToProject).not.toHaveBeenCalled()
  })

  it('refuses an address that is not one before anything is made', async () => {
    renderPage()
    await named('Survey', 'Research paper')
    fireEvent.change(screen.getByLabelText('People to invite'), { target: { value: 'bo@example.com, not-an-address' } })
    fireEvent.click(screen.getByRole('button', { name: 'Make the project' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('not-an-address is not an email address.')
    expect(groveApi.createTree).not.toHaveBeenCalled()
  })

  it('shows what was picked of a folder or repository already there', async () => {
    renderPage()
    await named('Desk', 'A folder or repository you already have')
    expect(screen.getByTestId('existing-source')).toBeInTheDocument()
    expect(screen.queryByLabelText(/Just for me/)).toBeNull()
  })

  it('says the Koala could not read the kinds rather than offering none, and offers them once it answers again', async () => {
    vi.mocked(groveApi.listTreeTypes).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockResolvedValue(TYPES)
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NewProject clusters={[]} onOpen={onOpen} onBack={onBack} />
      </QueryClientProvider>,
    )
    const failure = await screen.findByRole('alert')
    expect(failure).toHaveTextContent('Koala could not read its tree types: Request failed with status code 500')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('radio', { name: /^Freeform project/ })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
