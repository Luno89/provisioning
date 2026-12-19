import { vi, type Mock } from 'vitest'
import type * as Client from '../api/client'
import type { Verb } from './answering-api'

export const mockedApi = async (importOriginal: <T>() => Promise<T>, ...verbs: Verb[]): Promise<Omit<typeof Client, 'api'> & { api: Partial<Record<Verb, Mock>> }> => {
  const original = await importOriginal<typeof Client>()
  return { ...original, api: Object.fromEntries(verbs.map((verb) => [verb, vi.fn()])) }
}
