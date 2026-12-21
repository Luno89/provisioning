import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { RunSignals } from './EngineRun/PoisoningSignals'
import NeedsPicker from './NeedsPicker'
import * as poisoningApi from '../api/poisoning'
import { api as clientApi } from '../../../api/client'
import type { Verb } from '../../../test/answering-api'

const api = clientApi as unknown as Partial<Record<Verb, ReturnType<typeof vi.fn>>>

vi.mock('../api/poisoning', async (orig) => ({ ...(await orig<typeof poisoningApi>()), listRunSignals: vi.fn() }))
vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get'))
vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: ReactNode }) => <a>{children}</a> }))

const failure = new Error('Request failed with status code 500')

const renderIt = (ui: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>,
)

describe('engine views when the Koala cannot read what they show', () => {
  it('a run says it could not read what Koala noticed in it rather than that it noticed nothing', async () => {
    vi.mocked(poisoningApi.listRunSignals).mockRejectedValueOnce(failure).mockResolvedValue([])
    renderIt(<RunSignals runId="run-1" />)
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its signals for this run: Request failed with status code 500')
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    await vi.waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('a dependency picker says it could not read the dependencies in place of offering none, and calls none it needs missing', async () => {
    vi.mocked(api.get!).mockRejectedValueOnce(failure).mockResolvedValue({ data: { dependencies: [{ name: 'postgres', summary: 'a database' }] } })
    renderIt(<NeedsPicker value={['postgres']} onChange={() => undefined} />)
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its workspace dependencies: Request failed with status code 500')
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByTitle('postgres is not in your dependencies')).toBeNull()
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('combobox')).toBeInTheDocument()
    expect(screen.getByTitle('a database')).toBeInTheDocument()
  })
})
