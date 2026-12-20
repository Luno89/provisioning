import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import GameServerSettings from './GameServerSettings'
import * as schemasApi from '../api/app-schemas'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../api/app-schemas', async (importOriginal) => ({
  ...(await importOriginal<typeof schemasApi>()),
  getAppSchema: vi.fn(),
}))

describe('GameServerSettings', () => {
  it('says it could not read the settings schema, with Try again, and shows the settings once it reads them', async () => {
    vi.mocked(schemasApi.getAppSchema).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({
      appType: 'minecraft', categories: ['Server'], settings: [{ key: 'motd', env: 'MOTD', type: 'string', default: 'Hello', category: 'Server', label: 'Message of the day' }],
    })
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <GameServerSettings appType="minecraft" value={{}} onChange={vi.fn()} />
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await saysItCouldNotRead('settings schema for minecraft', 'Request failed with status code 502', () => screen.findByText('Message of the day'))
  })
})
