import { beforeEach, vi, type Mock } from 'vitest'
import type { api as Api } from '../api/client'

export type Verb = 'get' | 'post' | 'put' | 'patch' | 'delete'

export const answeringApi = (api: typeof Api, data: unknown = {}): Record<Verb, Mock> => {
  const verbs = api as unknown as Record<Verb, Mock>
  beforeEach(() => {
    vi.clearAllMocks()
    for (const verb of Object.values(verbs)) verb.mockResolvedValue({ data })
  })
  return verbs
}
