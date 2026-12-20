import { fireEvent, screen, within } from '@testing-library/react'
import { expect } from 'vitest'

export async function saysItCouldNotRead(what: string, error: string, shown: () => Promise<unknown>): Promise<void> {
  const notice = await screen.findByRole('alert')
  expect(notice).toHaveTextContent(`Koala could not read its ${what}: ${error}`)
  fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
  await shown()
  expect(screen.queryByRole('alert')).toBeNull()
}
