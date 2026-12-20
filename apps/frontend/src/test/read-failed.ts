import { fireEvent, screen, within } from '@testing-library/react'
import { expect } from 'vitest'

export const failingReads = new Set<string>()

export const switchableRead = (name: string, data: unknown) => () => (failingReads.has(name)
  ? { data: undefined, isError: true, error: new Error('Request failed with status code 502'), refetch: async () => undefined }
  : { data })

export async function saysItCouldNotRead(what: string, error: string, shown: () => Promise<unknown>): Promise<void> {
  const notice = await screen.findByRole('alert')
  expect(notice).toHaveTextContent(`Koala could not read its ${what}: ${error}`)
  fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
  await shown()
  expect(screen.queryByRole('alert')).toBeNull()
}
