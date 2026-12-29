import { expect } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'

export async function pickTarget(value: string, showing: string): Promise<void> {
  await screen.findByRole('option', { name: 'My Laptop' })
  const target = screen.getByRole('combobox', { name: 'Execution target' })
  expect(target).toHaveDisplayValue(showing)
  fireEvent.change(target, { target: { value } })
}
