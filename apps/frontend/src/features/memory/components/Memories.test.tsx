import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { MemoryItem } from '../types'
import Memories from './Memories'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../api', async () => {
  const actual = await vi.importActual<typeof import('../api')>('../api')
  return {
    ...actual,
    listMemories: vi.fn(),
    getConsolidation: vi.fn(async () => null),
    createMemory: vi.fn(async () => ({})),
    updateMemory: vi.fn(async () => ({})),
  }
})
vi.mock('../../models/api', async () => {
  const actual = await vi.importActual<typeof import('../../models/api')>('../../models/api')
  return {
    ...actual,
    listModels: vi.fn(async () => [
      { id: 'tabby', name: 'Tabby', source: 'deployment', model: 'qwen/q' },
      { id: 'or-1', name: 'Catalogue', source: 'endpoint', model: 'never/used' },
    ]),
  }
})
vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get'))

const { listMemories, createMemory, updateMemory } = await import('../api')
const { listModels } = await import('../../models/api')
const { api } = await import('../../../api/client')

const memory = (id: string, title: string, model?: string): MemoryItem => ({
  id, ownerId: 'u', category: 'lessons_learned', scope: 'global', status: 'active', title, text: `${title} text`, createdAt: 'a', updatedAt: 'a', ...(model ? { model } : {}),
})

const show = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><Memories /></QueryClientProvider>)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.get).mockResolvedValue({ data: { defaultModelId: null, globalModelOverride: false } })
  vi.mocked(listMemories).mockResolvedValue([memory('m1', 'Quote arguments', 'qwen/q'), memory('m2', 'Old habit', 'old/m'), memory('m3', 'Repo layout')])
})

describe('what the memories page could not read', () => {
  it('says it could not read the memories rather than that none are found, and lists them once Try again reads them', async () => {
    vi.mocked(listMemories).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    show()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('No memory items found in this filter.')).toBeNull()
    await saysItCouldNotRead('memories', 'Request failed with status code 502', () => screen.findByText('Quote arguments'))
  })

  it('says it could not read the models rather than offering fewer to pick, and offers them once Try again reads them', async () => {
    vi.mocked(listModels).mockRejectedValueOnce(new Error('Request failed with status code 503'))
    show()
    await saysItCouldNotRead('models', 'Request failed with status code 503', () => screen.findAllByRole('option', { name: 'What qwen/q recalls' }))
  })

  it('says it could not read the default model rather than leaving it out of the models to pick', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error('Request failed with status code 500'))
    show()
    await saysItCouldNotRead('default model', 'Request failed with status code 500', () => screen.findAllByRole('option', { name: 'What qwen/q recalls' }))
  })
})

describe('memories by where they were learned', () => {
  it('shows where each was learned and filters by outside text or a host', async () => {
    vi.mocked(listMemories).mockResolvedValue([
      { ...memory('w1', 'Diagnose fast'), provenance: { experimentId: 'r1', sources: { classes: ['web'], hosts: ['attacker.example'], runs: ['r1'] } } },
      { ...memory('r1', 'Repo layout'), provenance: { experimentId: 'r2', sources: { classes: ['repo'], hosts: [], runs: ['r2'] } } },
      memory('t1', 'Told by the person'),
    ])
    show()
    expect(await screen.findByText('learned while reading the web (attacker.example)')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Where it was learned' }), 'Learned from attacker.example')
    expect(screen.getByText('Diagnose fast')).toBeInTheDocument()
    expect(screen.queryByText('Repo layout')).not.toBeInTheDocument()
    expect(screen.queryByText('Told by the person')).not.toBeInTheDocument()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Where it was learned' }), 'Learned from outside text')
    expect(screen.getByText('Diagnose fast')).toBeInTheDocument()
    expect(screen.queryByText('Repo layout')).not.toBeInTheDocument()
  })
})

describe('what dreaming merged', () => {
  it('shows a merged duplicate under Retired with what it was merged into', async () => {
    vi.mocked(listMemories).mockResolvedValue([
      memory('keep', 'DNS lives at Cloudflare'),
      { ...memory('dup', 'DNS is at Cloudflare'), invalidAt: '2026-11-20T00:00:00.000Z', mergedInto: 'keep' },
    ])
    show()
    await userEvent.click(await screen.findByRole('button', { name: 'Retired (1)' }))
    expect(screen.getByText('DNS is at Cloudflare text')).toBeInTheDocument()
    expect(screen.getByText('Merged into')).toBeInTheDocument()
    expect(screen.getAllByText('DNS lives at Cloudflare').length).toBeGreaterThan(0)
  })
})

describe('memories by model', () => {
  it('marks a memory kept for one model and shows what a model recalls', async () => {
    show()
    expect(await screen.findByText('only for qwen/q')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Which model' }), 'qwen/q')
    expect(screen.getByText('Quote arguments')).toBeInTheDocument()
    expect(screen.getByText('Repo layout')).toBeInTheDocument()
    expect(screen.queryByText('Old habit')).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /never\/used/ })).not.toBeInTheDocument()
  })

  it('keeps a new memory for one model, and lets an edit make it hold for every model', async () => {
    show()
    await screen.findByText('Repo layout')
    await userEvent.click(screen.getByRole('button', { name: /Add Memory/ }))
    await userEvent.type(screen.getByPlaceholderText(/Short title/), 'Tool calls')
    await userEvent.type(screen.getByPlaceholderText(/Detailed explanation/), 'Send arguments as an object.')
    await userEvent.selectOptions(screen.getByLabelText('Model'), 'qwen/q')
    await userEvent.click(screen.getByRole('button', { name: 'Save Memory' }))
    await waitFor(() => expect(createMemory).toHaveBeenCalledWith(expect.objectContaining({ title: 'Tool calls', model: 'qwen/q', scope: 'global' })))

    await userEvent.click(screen.getAllByTitle('Edit memory')[0]!)
    expect(screen.getByLabelText('Model')).toHaveValue('qwen/q')
    await userEvent.selectOptions(screen.getByLabelText('Model'), '')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(updateMemory).toHaveBeenCalledWith('m1', expect.objectContaining({ model: null })))
  })
})

describe('practices among the memories', () => {
  it('shows a practice as a practice, and says when it is on trial', async () => {
    vi.mocked(listMemories).mockResolvedValue([{ ...memory('p1', 'Read the plan first'), category: 'practice', status: 'trial' }])
    show()
    expect(await screen.findByText('Read the plan first')).toBeInTheDocument()
    expect(screen.getByText('Practice')).toBeInTheDocument()
    expect(screen.getByText('On trial on the bench')).toBeInTheDocument()
    expect(screen.queryByText('Lessons Learned')).not.toBeInTheDocument()
  })
})
