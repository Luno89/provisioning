import { describe, it, expect, vi } from 'vitest'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'post'))

import { api } from '../../../api/client'
import { saveLlmCredentials } from './credentials'

describe('connecting a model provider', () => {
  it('sends the fields the provider asks for, a machine and port for one running on the person\'s own machine, and answers the models it found', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: { endpoints: [{ id: 'radiance-desk' }] } })
    await expect(saveLlmCredentials({ provider: 'radiance', machineId: 'desk', port: '8000', apiKey: 'rk-1' })).resolves.toEqual({ endpoints: [{ id: 'radiance-desk' }] })
    expect(api.post).toHaveBeenCalledWith('/credentials/llm', { provider: 'radiance', machineId: 'desk', port: '8000', apiKey: 'rk-1' })
  })
})
