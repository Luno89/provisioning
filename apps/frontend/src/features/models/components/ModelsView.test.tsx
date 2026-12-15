import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as credentialsApi from '../../infrastructure/api/credentials'
import type { LlmProviderField, LlmProviderStatus } from '../../infrastructure/api/credentials'
import * as machinesApi from '../../machines/api'
import ModelsView from './ModelsView'

vi.mock('../../infrastructure/api/credentials', async (orig) => ({
  ...(await orig<typeof credentialsApi>()),
  listLlmProviders: vi.fn(),
  saveLlmCredentials: vi.fn(async () => ({})),
  deleteLlmCredentials: vi.fn(async () => undefined),
}))
vi.mock('../../machines/api', async (orig) => ({
  ...(await orig<typeof machinesApi>()),
  useLocalAgentDevices: () => ({ data: [{ id: 'gpu-box', name: 'gpu-box', rootDir: '/home/me', createdAt: 't', online: true, agents: [], manualAgents: [] }] }),
}))
vi.mock('./DefaultModelPicker', () => ({ DefaultModelPicker: () => <div data-testid="default-model" /> }))

const key = (placeholder: string): LlmProviderField => ({ key: 'apiKey', label: 'API Key', kind: 'secret', placeholder, optional: false })
const catalogue = (openRouterModels = 0): LlmProviderStatus[] => [
  { kind: 'hosted', provider: 'openrouter', key: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', modelListAuth: false, docsUrl: '', icon: '◇', color: '#f60', connectsWithAccount: true, fields: [key('sk-or-v1-...')], needs: 'an API key', modelCount: openRouterModels, hasKey: openRouterModels > 0 },
  { kind: 'hosted', provider: 'groq', key: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', modelListAuth: false, docsUrl: '', icon: '⚡', color: '#f55', connectsWithAccount: false, fields: [key('gsk_...')], needs: 'an API key', modelCount: 0, hasKey: false },
  {
    kind: 'self-hosted', provider: 'radiance', key: 'radiance', label: 'Radiance', defaultPort: 8000, keyName: 'RADIANCE_API_KEY', docsUrl: '', icon: '✺', color: '#e85', connectsWithAccount: false, modelCount: 0, hasKey: false, needs: 'its address and its key',
    fields: [
      { key: 'machineId', label: 'Machine', kind: 'machine', placeholder: 'Type an address instead', optional: true },
      { key: 'port', label: 'Port', kind: 'port', placeholder: '8000', optional: true },
      { key: 'baseUrl', label: 'Address', kind: 'text', placeholder: 'http://100.64.0.7:8000', optional: true },
      { key: 'apiKey', label: 'API Key (RADIANCE_API_KEY)', kind: 'secret', placeholder: 'the key', optional: true },
    ],
  },
  {
    kind: 'custom', provider: 'custom', key: 'custom', label: 'Custom Endpoint', docsUrl: '', icon: '🔌', color: '#66f', connectsWithAccount: false, modelCount: 0, hasKey: false, needs: 'an endpoint address and a model name',
    fields: [
      { key: 'baseUrl', label: 'Base URL', kind: 'text', placeholder: 'https://your-api.com/v1', optional: false },
      { key: 'apiKey', label: 'API Key (optional)', kind: 'secret', placeholder: 'sk-...', optional: true },
      { key: 'model', label: 'Model Name', kind: 'text', placeholder: 'gpt-4o-mini', optional: false },
    ],
  },
]

const show = (client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) => render(
  <QueryClientProvider client={client}>
    <ModelsView />
  </QueryClientProvider>,
)

const card = async (label: string) => (await screen.findAllByTestId('model-provider')).find((one) => one.textContent?.includes(label))!

describe('the Models page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(credentialsApi.listLlmProviders).mockResolvedValue(catalogue(418))
  })

  it('shows the default model and every provider the server offers, with which are connected', async () => {
    show()
    expect(screen.getByTestId('default-model')).toBeInTheDocument()
    expect(await card('OpenRouter')).toHaveTextContent('418 models connected')
    expect(await card('Groq')).toHaveTextContent('Not connected')
    expect((await screen.findAllByTestId('model-provider')).map((one) => one.textContent)).toHaveLength(4)
  })

  it('connects a provider with its key', async () => {
    show()
    const groq = await card('Groq')
    fireEvent.click(within(groq).getByRole('button', { name: 'Connect' }))
    fireEvent.change(within(groq).getByPlaceholderText(/./), { target: { value: 'gsk-test' } })
    fireEvent.click(within(groq).getByRole('button', { name: /Connect and fetch models/ }))
    await waitFor(() => expect(credentialsApi.saveLlmCredentials).toHaveBeenCalledWith({ provider: 'groq', apiKey: 'gsk-test' }))
  })

  it('connects a Radiance on one of the person\'s machines with its port and key, or at an address they type', async () => {
    show()
    const radiance = await card('Radiance')
    fireEvent.click(within(radiance).getByRole('button', { name: 'Connect' }))
    expect(within(radiance).getByLabelText('Address')).toBeInTheDocument()
    expect(within(radiance).queryByLabelText('Port')).toBeNull()
    await within(radiance).findByRole('option', { name: 'gpu-box' })
    fireEvent.change(within(radiance).getByLabelText('Machine'), { target: { value: 'gpu-box' } })
    expect(within(radiance).queryByLabelText('Address')).toBeNull()
    expect(within(radiance).getByLabelText('Port')).toHaveAttribute('placeholder', '8000')
    fireEvent.change(within(radiance).getByLabelText('API Key (RADIANCE_API_KEY)'), { target: { value: 'rk' } })
    fireEvent.click(within(radiance).getByRole('button', { name: /Connect and fetch models/ }))
    await waitFor(() => expect(credentialsApi.saveLlmCredentials).toHaveBeenCalledWith({ provider: 'radiance', machineId: 'gpu-box', apiKey: 'rk' }))

    fireEvent.click(within(radiance).getByRole('button', { name: 'Connect' }))
    fireEvent.change(within(radiance).getByLabelText('Address'), { target: { value: 'http://100.64.0.7:8000' } })
    fireEvent.click(within(radiance).getByRole('button', { name: /Connect and fetch models/ }))
    await waitFor(() => expect(credentialsApi.saveLlmCredentials).toHaveBeenLastCalledWith({ provider: 'radiance', baseUrl: 'http://100.64.0.7:8000' }))
  })

  it('shows why a Radiance could not be connected', async () => {
    vi.mocked(credentialsApi.saveLlmCredentials).mockRejectedValueOnce(Object.assign(new Error('Request failed'), { isAxiosError: true, response: { status: 400, data: { error: 'Radiance at http://100.64.0.7:8000/v1 refused the key. Give the RADIANCE_API_KEY it was started with.' } } }))
    show()
    const radiance = await card('Radiance')
    fireEvent.click(within(radiance).getByRole('button', { name: 'Connect' }))
    fireEvent.change(within(radiance).getByLabelText('Address'), { target: { value: 'http://100.64.0.7:8000' } })
    fireEvent.click(within(radiance).getByRole('button', { name: /Connect and fetch models/ }))
    expect(await within(radiance).findByText(/refused the key\. Give the RADIANCE_API_KEY it was started with\./)).toBeInTheDocument()
  })

  it('offers the models a provider brings as soon as it is connected, refreshing the list every model picker reads', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const invalidated = vi.spyOn(client, 'invalidateQueries')
    show(client)
    const custom = await card('Custom Endpoint')
    fireEvent.click(within(custom).getByRole('button', { name: 'Connect' }))
    fireEvent.change(within(custom).getByLabelText('Base URL'), { target: { value: 'http://10.0.0.5:5000/v1' } })
    fireEvent.change(within(custom).getByLabelText('Model Name'), { target: { value: 'qwen' } })
    fireEvent.click(within(custom).getByRole('button', { name: /Connect and fetch models/ }))
    await waitFor(() => expect(invalidated.mock.calls.map(([filters]) => filters?.queryKey)).toEqual(expect.arrayContaining([['credentials', 'llm'], ['models']])))
  })

  it('connects OpenRouter through the person\'s own OpenRouter account, with pasting a key still there', async () => {
    vi.mocked(credentialsApi.listLlmProviders).mockResolvedValue(catalogue())
    show()
    const openrouter = await card('OpenRouter')
    expect(within(openrouter).getByRole('link', { name: 'Connect OpenRouter' })).toHaveAttribute('href', credentialsApi.openRouterConnectUrl())
    expect(openrouter).toHaveTextContent(/nothing paid is picked for you/)
    fireEvent.click(within(openrouter).getByRole('button', { name: 'Paste a key' }))
    expect(within(openrouter).getByPlaceholderText(/sk-or/)).toBeInTheDocument()
    expect(within(await card('Groq')).queryByRole('link', { name: /Connect/ })).toBeNull()
  })

  it('says what happened on the way back from OpenRouter, and takes it off the address', async () => {
    window.history.replaceState(null, '', `/?openrouterError=${encodeURIComponent('OpenRouter did not give Koala a key.')}#/studio/models`)
    show()
    expect(await screen.findByRole('status')).toHaveTextContent('OpenRouter did not give Koala a key.')
    expect(window.location.search).toBe('')
    expect(window.location.hash).toBe('#/studio/models')
    window.history.replaceState(null, '', '/')
  })

  it('removes a provider only after asking', async () => {
    show()
    const openrouter = await card('OpenRouter')
    fireEvent.click(within(openrouter).getByRole('button', { name: 'Remove OpenRouter' }))
    expect(credentialsApi.deleteLlmCredentials).not.toHaveBeenCalled()
    fireEvent.click(within(openrouter).getByRole('button', { name: 'Remove it' }))
    await waitFor(() => expect(credentialsApi.deleteLlmCredentials).toHaveBeenCalledWith('openrouter'))
  })
})
