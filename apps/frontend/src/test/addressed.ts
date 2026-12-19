import { expect, it, type Mock } from 'vitest'
import type { Verb } from './answering-api'

export interface Addressed {
  does: string
  call: () => Promise<unknown>
  verb: Verb
  sent: unknown[]
  answer?: unknown
  gives?: unknown
}

export const itAddresses = (verbs: Record<Verb, Mock>, rows: Addressed[]): void => {
  it.each(rows)('$does', async (row) => {
    if ('answer' in row) verbs[row.verb].mockResolvedValue({ data: row.answer })
    const given = await row.call()
    expect(verbs[row.verb]).toHaveBeenCalledWith(...row.sent)
    if ('gives' in row) expect(given).toEqual(row.gives)
  })
}
