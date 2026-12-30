import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as homeApi from '../api/home'
import type { HomeLine } from '../api/home'
import * as runningApi from '../../infrastructure/api/running'
import * as modelsApi from '../../models/api'
import * as machinesApi from '../../machines/api'
import * as groveApi from '../../projects/api/grove'
import * as projectsApi from '../../projects/api/projects'
import * as talkApi from '../../projects/api/talk'
import type { Deployment } from '../../apps'
import { HomePage } from './HomePage'

vi.mock('../api/home', async (orig) => ({ ...(await orig<typeof homeApi>()), getHome: vi.fn() }))
vi.mock('../../infrastructure/api/running', async (orig) => ({ ...(await orig<typeof runningApi>()), getRunning: vi.fn() }))
vi.mock('../../models/api', async (orig) => ({ ...(await orig<typeof modelsApi>()), listModels: vi.fn(), getDefaultModel: vi.fn() }))
vi.mock('../../machines/api', async (orig) => ({ ...(await orig<typeof machinesApi>()), listLocalAgentDevices: vi.fn() }))
vi.mock('../../projects/api/grove', async (orig) => ({ ...(await orig<typeof groveApi>()), listTrees: vi.fn() }))
vi.mock('../../projects/api/projects', async (orig) => ({ ...(await orig<typeof projectsApi>()), listProjects: vi.fn() }))
vi.mock('../../projects/api/talk', async (orig) => ({ ...(await orig<typeof talkApi>()), getTalk: vi.fn() }))

const deployments = [
  { id: 'shop', name: 'Shop ERP', appType: 'odoo', clusterId: 'c1', status: 'running' },
  { id: 'books', name: 'Audiobooks', appType: 'audiobookshelf', clusterId: 'c2', status: 'unhealthy' },
] as unknown as Deployment[]

const clusters = [{ id: 'c1', name: 'study-pc', status: 'healthy' }, { id: 'c2', name: 'attic-server', status: 'healthy' }] as never

const device = (id: string, name: string, online: boolean) => ({ id, name, rootDir: '/', createdAt: 't', online, agents: [], manualAgents: [], agentSignIns: {}, hiddenFolders: [], ...(online ? {} : { lastSeenAt: '2026-12-28T09:00:00.000Z' }) }) as machinesApi.LocalAgentDevice

const qwen = { id: 'm1', name: 'qwen', source: 'deployment', kind: 'vllm', model: 'Qwen3 27B' } as modelsApi.ModelProvider

const asked = vi.fn(async (_text: string): Promise<void> => undefined)

const show = (given: { deployments?: Deployment[]; appsRead?: boolean } = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <HomePage deployments={given.deployments ?? deployments} clusters={clusters} appsRead={given.appsRead ?? true} onAsk={asked} />
  </QueryClientProvider>,
)

const needs = (lines: HomeLine[]) => vi.mocked(homeApi.getHome).mockResolvedValue({ needsYou: { count: lines.length, lines, unread: [] }, checkedAt: new Date().toISOString() })

const failed: HomeLine = { id: 'failure:run:r1', kind: 'failure', failure: { id: 'run:r1', workflowId: 'r1', kind: 'chat', title: 'Koala answering', opens: { kind: 'chat', id: 'c1' }, reason: 'the model did not answer', failedAt: new Date().toISOString() }, opens: { kind: 'chat', id: 'c1' } }

beforeEach(() => {
  vi.clearAllMocks()
  needs([])
  vi.mocked(talkApi.getTalk).mockResolvedValue({ projects: [] })
  vi.mocked(runningApi.getRunning).mockResolvedValue({ items: [{ workflowId: 'run-1', kind: 'chat', title: 'Koala answering in "Labels"', since: new Date().toISOString(), opens: { kind: 'chat', id: 'c1' }, cancel: { via: 'run' } }], bench: { paused: false }, keeper: { paused: false, held: 0 } })
  vi.mocked(modelsApi.listModels).mockResolvedValue([qwen])
  vi.mocked(modelsApi.getDefaultModel).mockResolvedValue({ defaultModelId: 'm1', globalModelOverride: false })
  vi.mocked(machinesApi.listLocalAgentDevices).mockResolvedValue([device('d1', 'study-pc', true), device('d2', 'attic-server', false)])
  vi.mocked(groveApi.listTrees).mockResolvedValue([{ id: 't1', name: 'Shop ERP customisation', branchCount: 3, projectIds: ['p1'] }] as never)
  vi.mocked(projectsApi.listProjects).mockResolvedValue([{ id: 'p1', name: 'shop-erp' }, { id: 'p2', name: 'Garden sensor notes' }] as never)
})

describe('Home, for someone whose Koala has a model', () => {
  it('shows what needs them, what runs, and short lists of their apps, projects and machines and the model Koala thinks with, in that order', async () => {
    show()
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Koala thinks with' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Running now · 1' })).toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['Needs you', 'Recent talk', 'Running now · 1', 'Apps', 'Projects', 'Machines', 'Koala thinks with'])
    expect(await screen.findByText('Everything is healthy, and nothing waits on you.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Everything that ran' })).toHaveAttribute('href', '#/activity')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('lists the rooms last spoken in across their projects, newest first and five at most, with what was said, the unread count and a way in', async () => {
    const room = (id: string, title: string, at: string, unread = 0) => ({ conversationId: id, room: id, title, unread, named: 0, last: { by: 'sam@example.com', said: `about ${title}`, at } })
    const minutes = (ago: number) => new Date(Date.now() - ago * 60_000).toISOString()
    vi.mocked(talkApi.getTalk).mockResolvedValue({ projects: [
      { id: 'p1', name: 'Shop ERP', unread: 2, named: 0, rooms: [room('general', '# general', minutes(9)), room('story-l1', 'Invoice footer', minutes(2), 2), { conversationId: 'c9', room: 'c9', title: 'Never used', unread: 0, named: 0 }] },
      { id: 'p2', name: 'Garden', unread: 0, named: 0, rooms: [room('general', '# general', minutes(5)), room('c1', 'Pumps', minutes(6)), room('c2', 'Soil', minutes(7)), room('c3', 'Old', minutes(90))] },
    ] })
    show()
    const talk = await screen.findByRole('list', { name: 'Recent talk' })
    expect(within(talk).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      'Invoice footer · Shop ERPsam@example.com: “about Invoice footer” · 2m ago 2Open',
      '# general · Gardensam@example.com: “about # general” · 5m agoOpen',
      'Pumps · Gardensam@example.com: “about Pumps” · 6m agoOpen',
      'Soil · Gardensam@example.com: “about Soil” · 7m agoOpen',
      '# general · Shop ERPsam@example.com: “about # general” · 9m agoOpen',
    ])
    expect(within(talk).getByLabelText('2 unread')).toBeInTheDocument()
    expect(within(talk).getByRole('link', { name: 'Open Invoice footer in Shop ERP' })).toHaveAttribute('href', '#/projects/p1/talk/story-l1')
    vi.mocked(talkApi.getTalk).mockResolvedValue({ projects: [] })
  })

  it('says so when nothing was said yet, and when the talk could not be read', async () => {
    const { unmount } = show()
    expect(await screen.findByText('Nothing has been said in your projects yet.')).toBeInTheDocument()
    unmount()
    vi.mocked(talkApi.getTalk).mockRejectedValueOnce(new Error('Request failed with status code 500'))
    show()
    expect(await screen.findByText(/Koala could not read its unread messages: Request failed with status code 500/)).toBeInTheDocument()
    expect(screen.queryByText('Nothing has been said in your projects yet.')).toBeNull()
  })

  it('lists each app with its state and where it runs, opening the app', async () => {
    show()
    const apps = await screen.findByRole('list', { name: 'Apps' })
    expect(within(apps).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      'Shop ERPodoo · study-pc · RunningOpen',
      'Audiobooksaudiobookshelf · attic-server · Not runningOpen',
    ])
    expect(within(apps).getByRole('link', { name: 'Open Shop ERP' })).toHaveAttribute('href', '#/apps/shop')
    expect(screen.getByRole('link', { name: 'All apps' })).toHaveAttribute('href', '#/apps')
  })

  it('says it is still reading the apps rather than that there are none, and offers the catalogue once there are none', async () => {
    const { unmount } = show({ deployments: [], appsRead: false })
    expect(await screen.findByText('Reading your apps…')).toBeInTheDocument()
    expect(screen.queryByText(/You have no apps yet/)).toBeNull()
    unmount()
    show({ deployments: [], appsRead: true })
    expect(await screen.findByText('You have no apps yet.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Browse apps' })).toHaveAttribute('href', '#/apps/new')
  })

  it('lists each project once, a plan with its repository as one, opening it', async () => {
    show()
    const projects = await screen.findByRole('list', { name: 'Projects' })
    expect(await within(projects).findByRole('link', { name: 'Open shop-erp' })).toHaveAttribute('href', '#/projects/p1')
    expect(within(projects).getByRole('link', { name: 'Open Garden sensor notes' })).toHaveAttribute('href', '#/projects/p2')
    expect(within(projects).getAllByRole('listitem')).toHaveLength(2)
    expect(screen.getByRole('link', { name: 'All projects' })).toHaveAttribute('href', '#/projects')
  })

  it('lists each machine, online or since when it is not, opening it', async () => {
    show()
    const machines = await screen.findByRole('list', { name: 'Machines' })
    expect(await within(machines).findByRole('link', { name: 'Open study-pc' })).toHaveAttribute('href', '#/machines/d1')
    expect(within(machines).getAllByRole('listitem')[0]).toHaveTextContent('study-pcOnline')
    expect(within(machines).getAllByRole('listitem')[1]).toHaveTextContent(/attic-serverOffline, last seen .*2026/)
  })

  it('names the model Koala thinks with, and where to change it', async () => {
    show()
    const model = await screen.findByRole('list', { name: 'Koala thinks with' })
    expect(await within(model).findByText('[vLLM] Qwen3 27B · qwen')).toBeInTheDocument()
    expect(within(model).getByRole('link', { name: 'Change the model Koala thinks with' })).toHaveAttribute('href', '#/models')
  })

  it('hands what the person typed to Koala, and nothing when the box is empty', async () => {
    show()
    const box = await screen.findByRole('textbox', { name: 'Ask Koala' })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect(asked).not.toHaveBeenCalled()
    fireEvent.change(box, { target: { value: '  Is anything of mine not working?  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1))
    expect(asked.mock.calls[0]?.[0]).toBe('Is anything of mine not working?')
  })

  it('keeps the words and says why when Koala could not be asked', async () => {
    asked.mockRejectedValueOnce(new Error('Request failed with status code 503'))
    show()
    const box = await screen.findByRole('textbox', { name: 'Ask Koala' })
    fireEvent.change(box, { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not be asked: Request failed with status code 503')
    expect(box).toHaveValue('hello')
  })

  it('says which of its lists it could not read, each with why, rather than showing them empty', async () => {
    vi.mocked(machinesApi.listLocalAgentDevices).mockRejectedValue(new Error('Request failed with status code 502'))
    vi.mocked(groveApi.listTrees).mockRejectedValue(new Error('Request failed with status code 503'))
    vi.mocked(modelsApi.listModels).mockRejectedValue(new Error('Request failed with status code 504'))
    show()
    expect(await screen.findByText('Koala could not read its machines: Request failed with status code 502')).toBeInTheDocument()
    expect(await screen.findByText('Koala could not read its projects: Request failed with status code 503')).toBeInTheDocument()
    expect(await screen.findByText('Koala could not read its models: Request failed with status code 504')).toBeInTheDocument()
    expect(screen.queryByText('No machine is added yet.')).toBeNull()
    expect(screen.queryByText('You have no projects yet.')).toBeNull()
  })

  it('says it could not read whether Koala has a model, rather than taking the person for a newcomer', async () => {
    vi.mocked(modelsApi.getDefaultModel).mockRejectedValue(new Error('Request failed with status code 500'))
    show()
    expect(await screen.findByText('Koala could not read its default model: Request failed with status code 500')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'First steps' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Needs you' })).toBeInTheDocument()
  })
})

describe('Home, on a first visit, while Koala has no model', () => {
  beforeEach(() => {
    vi.mocked(modelsApi.getDefaultModel).mockResolvedValue({ defaultModelId: null, globalModelOverride: false })
    vi.mocked(modelsApi.listModels).mockResolvedValue([])
    vi.mocked(machinesApi.listLocalAgentDevices).mockResolvedValue([])
    vi.mocked(runningApi.getRunning).mockResolvedValue({ items: [], bench: { paused: false }, keeper: { paused: false, held: 0 } })
  })

  it('shows three steps in place of the page: add a machine, give Koala a model, say hello or add an app, each leading there', async () => {
    show({ deployments: [] })
    const steps = await screen.findByRole('list', { name: 'First steps' })
    expect(within(steps).getAllByRole('listitem').map((step) => step.querySelector('.truncate')?.textContent)).toEqual([
      'Add your machine',
      'Give Koala a model to think with',
      'Say hello, or put an app on your machine',
    ])
    expect(within(steps).getByRole('link', { name: 'Add my machine' })).toHaveAttribute('href', '#/machines/add')
    expect(within(steps).getByRole('link', { name: 'Choose a model' })).toHaveAttribute('href', '#/models')
    expect(within(steps).getByRole('link', { name: 'Connect OpenRouter' }).getAttribute('href')).toMatch(/\/credentials\/llm\/openrouter\/connect$/)
    expect(within(steps).getByRole('link', { name: 'Paste a key' })).toHaveAttribute('href', '#/settings/connections')
    expect(within(steps).getByRole('link', { name: 'Open chat' })).toHaveAttribute('href', '#/chat')
    expect(within(steps).getByRole('link', { name: 'Browse apps' })).toHaveAttribute('href', '#/apps/new')
    expect(steps).toHaveTextContent('Run one on your machine (nothing leaves it), connect OpenRouter, or use a subscription you already have, like Claude Code.')
    expect(screen.queryByRole('textbox', { name: 'Ask Koala' })).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Apps' })).toBeNull()
    expect(screen.queryByRole('heading', { name: /Running now/ })).toBeNull()
    expect(screen.queryByRole('heading', { name: /Needs you/ })).toBeNull()
  })

  it('marks the machine as added, by name, and says a model is there to pick once one is', async () => {
    vi.mocked(machinesApi.listLocalAgentDevices).mockResolvedValue([device('d1', 'study-pc', true)])
    vi.mocked(modelsApi.listModels).mockResolvedValue([qwen])
    show({ deployments: [] })
    const steps = await screen.findByRole('list', { name: 'First steps' })
    const first = within(steps).getAllByRole('listitem')[0]!
    expect(first).toHaveTextContent('Your machine is added')
    expect(first).toHaveTextContent('study-pc')
    expect(within(first).getByRole('link', { name: 'See it' })).toHaveAttribute('href', '#/machines')
    expect(steps).toHaveTextContent('You have models Koala can use. Pick the one it and its agents think with; you can change it any time on Models.')
    expect(within(steps).queryByRole('link', { name: 'Connect OpenRouter' })).toBeNull()
  })

  it('still shows what needs the person and what runs, when something does', async () => {
    needs([failed])
    vi.mocked(runningApi.getRunning).mockResolvedValue({ items: [{ workflowId: 'run-1', kind: 'chat', title: 'Koala answering', since: new Date().toISOString(), opens: { kind: 'chat', id: 'c1' }, cancel: { via: 'run' } }], bench: { paused: false }, keeper: { paused: false, held: 0 } })
    show({ deployments: [] })
    expect(await screen.findByRole('list', { name: 'First steps' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Needs you · 1' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Running now · 1' })).toBeInTheDocument()
  })

  it('says it could not read the models rather than telling the person they have none', async () => {
    vi.mocked(modelsApi.listModels).mockRejectedValue(new Error('Request failed with status code 504'))
    show({ deployments: [] })
    const steps = await screen.findByRole('list', { name: 'First steps' })
    expect(within(steps).getByText('Koala could not read its models: Request failed with status code 504')).toBeInTheDocument()
    expect(within(steps).queryByRole('link', { name: 'Connect OpenRouter' })).toBeNull()
    expect(steps).not.toHaveTextContent('Run one on your machine')
    expect(within(steps).getByRole('link', { name: 'Choose a model' })).toHaveAttribute('href', '#/models')
  })

  it('says it could not read the machines rather than asking for one to be added', async () => {
    vi.mocked(machinesApi.listLocalAgentDevices).mockRejectedValue(new Error('Request failed with status code 502'))
    show({ deployments: [] })
    const steps = await screen.findByRole('list', { name: 'First steps' })
    expect(await within(steps).findByText('Koala could not read its machines: Request failed with status code 502')).toBeInTheDocument()
    expect(within(steps).queryByText('Add your machine')).toBeNull()
  })
})
