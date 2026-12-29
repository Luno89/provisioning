import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { DefaultModelPicker } from './DefaultModelPicker'
import { ModelConfigDrawer } from './ModelConfigDrawer'
import { ModelPicker } from './ModelPicker'
import ModelSelector from './ModelSelector/ModelSelector'
import { ModelProviders } from './ModelProviders'
import { FirstModel } from './FirstModel'
import { MachineChoices } from '../../machines'
import { api as clientApi } from '../../../api/client'

vi.mock('../../../api/client', async (importOriginal) => {
  const mocked = await (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get')
  const original = await importOriginal<typeof import('../../../api/client')>()
  return { ...mocked, api: { ...mocked.api, defaults: original.api.defaults } }
})

const failure = new Error('Request failed with status code 500')
const desk = [{
  id: 'd1', name: 'desk', rootDir: '/home/me/koala', createdAt: 't', online: true, manualAgents: [], agentSignIns: {},
  agents: [{ id: 'claude-code', title: 'Claude Code', state: 'ready', source: 'found' }],
}]
const onDesk = 'machine:d1:claude-code'
const opus = { id: 'm1', name: 'OpenRouter · anthropic/opus', source: 'endpoint', sourceLabel: 'OpenRouter', model: 'anthropic/opus' }

const answers = new Map<string, unknown>()
const failing = new Set<string>()

const renderIt = (ui: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>,
)

const failsUntilBack = (...urls: string[]) => { for (const url of urls) failing.add(url) }

const saysUnreadThenShows = async (what: string, shown: () => Promise<unknown>) => {
  const notices = await screen.findAllByRole('alert')
  expect(notices[0]).toHaveTextContent(`Koala could not read its ${what}: Request failed with status code 500`)
  failing.clear()
  fireEvent.click(within(notices[0]!).getByRole('button', { name: 'Try again' }))
  await shown()
  expect(screen.queryByRole('alert')).toBeNull()
}

const saysUnreadRatherThan = async (ui: ReactNode, claim: RegExp, what: string, shown: () => Promise<unknown>) => {
  renderIt(ui)
  expect(await screen.findAllByRole('alert')).not.toHaveLength(0)
  expect(screen.queryByText(claim)).toBeNull()
  await saysUnreadThenShows(what, shown)
}

beforeEach(() => {
  vi.clearAllMocks()
  sessionStorage.clear()
  failing.clear()
  answers.clear()
  answers.set('/models', [opus])
  answers.set('/models/default', { defaultModelId: 'm1', globalModelOverride: false })
  answers.set('/mesh/local-agents', desk)
  answers.set('/mesh/local-agents/d1/models', { models: [], totalBytes: 0 })
  answers.set('/credentials/llm', { providers: [] })
  answers.set('/clusters', [])
  vi.mocked(clientApi.get).mockImplementation((url: string) => {
    if (failing.has(url)) return Promise.reject(failure)
    return answers.has(url) ? Promise.resolve({ data: answers.get(url) }) : Promise.reject(new Error(`nothing answers ${url}`))
  })
})

describe('a model choice on a machine when Koala cannot read the machines', () => {
  beforeEach(() => {
    answers.set('/models', [])
    answers.set('/models/default', { defaultModelId: onDesk, globalModelOverride: false })
    failsUntilBack('/mesh/local-agents')
  })

  it.each([
    ['the default model', () => <DefaultModelPicker />],
    ['a chat\'s model', () => <ModelConfigDrawer isOpen onClose={() => undefined} selectedModelId={onDesk} runsOnId={onDesk} cannotRun={undefined} onSelectModel={() => undefined} reach="chat" onReach={() => undefined} />],
    ['a model selector', () => <ModelSelector value={onDesk} onChange={() => undefined} />],
  ])('%s says it could not read the machines rather than that its machine is gone', async (_where, ui) => {
    await saysUnreadRatherThan(ui(), /a machine that is gone/, 'machines', () => screen.findByText(/^Claude Code · desk/))
  })

  it('the machines offered beside the models say Koala could not read them rather than offering none', async () => {
    renderIt(<MachineChoices selectedId={null} onSelect={() => undefined} />)
    await saysUnreadThenShows('machines', () => screen.findByLabelText('Expand desk'))
  })
})

describe('what a person runs on when Koala cannot read the models or the default', () => {
  const drawer = (selectedModelId: string | null) => <ModelConfigDrawer isOpen onClose={() => undefined} selectedModelId={selectedModelId} runsOnId="m1" cannotRun={undefined} onSelectModel={() => undefined} reach="chat" onReach={() => undefined} />

  it.each([
    ['the default model', 'models', '/models', () => <DefaultModelPicker />, /no longer in your list/, () => screen.findAllByText(/anthropic\/opus/)],
    ['the default model', 'default model', '/models/default', () => <DefaultModelPicker />, /not set/, () => screen.findByText('Clear the default')],
    ['a chat\'s model', 'models', '/models', () => drawer('m1'), /^m1$/, () => screen.findAllByText(/anthropic\/opus/)],
    ['a chat\'s model', 'default model', '/models/default', () => drawer(null), /none set/, () => screen.findByText(/Follow the account default \(/)],
  ] as const)('%s says it could not read the %s rather than claiming what it does not know', async (_where, what, url, ui, claim, shown) => {
    failsUntilBack(url)
    await saysUnreadRatherThan(ui(), claim, what, shown)
  })

  it('a model selector says it could not read the models rather than that there are none', async () => {
    failsUntilBack('/models')
    renderIt(<ModelSelector value={null} onChange={() => undefined} />)
    expect(await screen.findAllByRole('alert')).not.toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Model' }))
    expect(screen.queryByText(/No models yet/)).toBeNull()
    await saysUnreadThenShows('models', () => screen.findByText('Account default · OpenRouter · anthropic/opus'))
  })

  it('a model selector says it could not read the default rather than leaving it out', async () => {
    failsUntilBack('/models/default')
    renderIt(<ModelSelector value={null} onChange={() => undefined} />)
    await saysUnreadThenShows('default model', () => screen.findByText('Account default · OpenRouter · anthropic/opus'))
  })
})

describe('the model picker when Koala cannot read what it offers', () => {
  const picker = () => renderIt(<ModelPicker models={[]} selectedId={null} onSelect={() => undefined} machines={{}} />)

  it.each([
    ['model providers', '/credentials/llm'],
    ['clusters', '/clusters'],
    ['machines', '/mesh/local-agents'],
  ])('says it could not read its %s rather than that there are no models', async (what, url) => {
    failsUntilBack(url)
    picker()
    expect(await screen.findAllByRole('alert')).not.toHaveLength(0)
    expect(screen.queryByText(/No models yet/)).toBeNull()
    await saysUnreadThenShows(what, () => screen.findByLabelText('Expand desk'))
  })
})

describe('the providers\' keys when Koala cannot read the providers', () => {
  it('says it could not read them, with Try again, and lists them once it answers', async () => {
    answers.set('/credentials/llm', { providers: [{ key: 'openrouter', label: 'OpenRouter', connected: false, fields: [], modelCount: 0 }] })
    failsUntilBack('/credentials/llm')
    renderIt(<ModelProviders />)
    await saysUnreadThenShows('model providers', () => screen.findByTestId('model-provider'))
  })

  it('says it could not read the machines a provider could run on rather than offering none', async () => {
    answers.set('/credentials/llm', { providers: [{
      kind: 'self-hosted', provider: 'radiance', key: 'radiance', label: 'Radiance', docsUrl: '', icon: '✺', color: '#e85', connectsWithAccount: false, modelCount: 0, hasKey: false, needs: 'its address and its key',
      fields: [{ key: 'machineId', label: 'Machine', kind: 'machine', placeholder: 'Type an address instead', optional: true }],
    }] })
    failsUntilBack('/mesh/local-agents')
    renderIt(<ModelProviders />)
    const card = await screen.findByTestId('model-provider')
    fireEvent.click(within(card).getByRole('button', { name: 'Connect' }))
    const notice = await within(card).findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its machines: Request failed with status code 500')
    failing.clear()
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(await within(card).findByRole('option', { name: 'desk' })).toBeInTheDocument()
    expect(within(card).queryByRole('alert')).toBeNull()
  })
})

describe('the first-model prompt when Koala cannot read what the person has', () => {
  beforeEach(() => {
    answers.set('/models', [])
    answers.set('/models/default', { defaultModelId: null, globalModelOverride: false })
    answers.set('/mesh/local-agents', [])
  })

  it.each([
    ['models', '/models'],
    ['default model', '/models/default'],
    ['machines', '/mesh/local-agents'],
  ])('says it could not read the %s rather than telling them they have no model', async (what, url) => {
    failsUntilBack(url)
    renderIt(<FirstModel />)
    expect(await screen.findAllByRole('alert')).not.toHaveLength(0)
    expect(screen.queryByRole('link', { name: 'Connect OpenRouter' })).toBeNull()
    await saysUnreadThenShows(what, () => screen.findByRole('link', { name: 'Connect OpenRouter' }))
  })
})
