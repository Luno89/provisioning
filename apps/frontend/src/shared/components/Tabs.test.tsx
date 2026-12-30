import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { Tabs } from './Tabs'

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'people', label: 'People' },
  { id: 'logs', label: 'Logs' },
] as const

const shown = (current: (typeof TABS)[number]['id'] = 'overview') => {
  const choose = vi.fn()
  render(<Tabs label="An app" tabs={TABS} current={current} onChoose={choose} />)
  return choose
}

describe('tabs', () => {
  it('lists its tabs in order and marks the one that is open', () => {
    shown('people')
    const tabs = within(screen.getByRole('tablist', { name: 'An app' })).getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Overview', 'People', 'Logs'])
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false'])
  })

  it('opens the tab that is pressed', () => {
    const choose = shown()
    fireEvent.click(screen.getByRole('tab', { name: 'Logs' }))
    expect(choose).toHaveBeenCalledWith('logs')
  })

  it('takes the keyboard on the open tab only, and the arrows move to its neighbours', () => {
    const choose = shown('people')
    const [overview, people, logs] = screen.getAllByRole('tab')
    expect([overview, people, logs].map((tab) => tab!.tabIndex)).toEqual([-1, 0, -1])
    fireEvent.keyDown(people!, { key: 'ArrowRight' })
    expect(choose).toHaveBeenLastCalledWith('logs')
    expect(logs).toHaveFocus()
    fireEvent.keyDown(people!, { key: 'ArrowLeft' })
    expect(choose).toHaveBeenLastCalledWith('overview')
    expect(overview).toHaveFocus()
  })

  it('goes round from the last tab to the first, and Home and End go to the ends', () => {
    const choose = shown('logs')
    const logs = screen.getByRole('tab', { name: 'Logs' })
    fireEvent.keyDown(logs, { key: 'ArrowRight' })
    expect(choose).toHaveBeenLastCalledWith('overview')
    fireEvent.keyDown(logs, { key: 'End' })
    expect(choose).toHaveBeenLastCalledWith('logs')
    fireEvent.keyDown(logs, { key: 'Home' })
    expect(choose).toHaveBeenLastCalledWith('overview')
  })

  it('leaves every other key alone', () => {
    const choose = shown()
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Overview' }), { key: 'a' })
    expect(choose).not.toHaveBeenCalled()
  })
})
