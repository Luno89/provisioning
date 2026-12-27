import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { ReadFailed } from './ReadFailed'

const shown = (at: Date, day?: Intl.DateTimeFormatOptions) => at.toLocaleString(undefined, { ...day, hour: '2-digit', minute: '2-digit' })

describe('what a page says of a read that failed', () => {
  it('says it could not be read when nothing was read before, and Try again asks again', () => {
    const retry = vi.fn()
    render(<ReadFailed unread={{ what: 'machines', error: new Error('down'), retry }} />)
    expect(screen.getByRole('alert').textContent).toContain('Koala could not read its machines: down')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(retry).toHaveBeenCalledOnce()
  })

  it('says since when it could not be refreshed, and that what is shown is from then, when an earlier answer is still shown', () => {
    const since = new Date()
    render(<ReadFailed unread={{ what: 'machines', error: new Error('down'), retry: vi.fn(), since }} />)
    expect(screen.getByRole('alert').textContent).toContain(`Koala has not been able to refresh its machines since ${shown(since)}, so what is shown may be out of date: down`)
  })

  it('says the day too when the earlier answer is not from today', () => {
    const since = new Date(2026, 0, 5, 9, 30)
    render(<ReadFailed unread={{ what: 'machines', error: new Error('down'), retry: vi.fn(), since }} />)
    expect(screen.getByRole('alert').textContent).toContain(`since ${shown(since, { month: 'short', day: 'numeric' })}, so what is shown`)
  })
})
