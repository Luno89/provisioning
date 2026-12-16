import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../api/client', async (importOriginal) => (await import('../../test/mocked-api')).mockedApi(importOriginal, 'get', 'delete'))

import { api } from '../../api/client'
import { listMachineModels, removeMachineModel } from './api'

const get = vi.mocked(api.get)
const del = vi.mocked(api.delete)

beforeEach(() => {
  vi.clearAllMocks()
})

describe('downloaded models machine api', () => {
  it('requests a machine\'s downloaded models list', async () => {
    const payload = { totalBytes: 512, models: [{ cache: 'vllm-model-cache', folder: 'acme-tiny', sizeBytes: 512, complete: true, usedBy: [] }] }
    get.mockResolvedValue({ data: payload })
    await expect(listMachineModels('dev-1')).resolves.toEqual(payload)
    expect(get).toHaveBeenCalledWith('/mesh/local-agents/dev-1/models')
  })

  it('requests removing one cached model from a machine with encoded path segments', async () => {
    del.mockResolvedValue({ data: { removed: true } })
    await expect(removeMachineModel('dev-1', 'vllm-model-cache', 'acme-tiny')).resolves.toEqual({ removed: true })
    expect(del).toHaveBeenCalledWith('/mesh/local-agents/dev-1/models/vllm-model-cache/acme-tiny')
  })
})
