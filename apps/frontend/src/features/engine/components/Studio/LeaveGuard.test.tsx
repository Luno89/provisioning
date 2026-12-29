import { describe, expect, it, onTestFinished } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createHashHistory, createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useNavigate, type RouterHistory } from '@tanstack/react-router'
import { useState } from 'react'
import LeaveGuard from './LeaveGuard'
import { useUnsaved } from '../../hooks/useUnsaved'

function Editor() {
  const [dirty, setDirty] = useState(false)
  const unsaved = useUnsaved(dirty)
  const navigate = useNavigate()
  return (
    <>
      <button type="button" onClick={() => setDirty(true)}>Edit</button>
      <button type="button" onClick={() => { unsaved.nothingToLose(); void navigate({ to: '/other' as never }) }}>Save and go</button>
      <LeaveGuard unsaved={unsaved} what="this procedure" />
    </>
  )
}

const open = async (history: RouterHistory = createMemoryHistory({ initialEntries: ['/'] })): Promise<RouterHistory> => {
  const root = createRootRoute({ component: Outlet })
  const routeTree = root.addChildren([
    createRoute({ getParentRoute: () => root, path: '/', component: Editor }),
    createRoute({ getParentRoute: () => root, path: '/other', component: () => <p>The other page</p> }),
  ])
  render(<RouterProvider router={createRouter({ routeTree, history }) as never} />)
  await screen.findByRole('button', { name: 'Edit' })
  return history
}

const leave = async (history: RouterHistory): Promise<void> => { await act(async () => { history.push('/other'); await Promise.resolve() }) }

describe('leaving an editor with edits that were not saved', () => {
  it('leaves at once when nothing is unsaved', async () => {
    await leave(await open())
    expect(await screen.findByText('The other page')).toBeInTheDocument()
  })

  it('asks first when something is, stays when told to, and leaves when told to', async () => {
    const router = await open()
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await leave(router)
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('Your edits to this procedure are not saved')
    await userEvent.click(screen.getByRole('button', { name: 'Stay and keep editing' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument()

    await leave(router)
    await userEvent.click(await screen.findByRole('button', { name: 'Leave without saving' }))
    expect(await screen.findByText('The other page')).toBeInTheDocument()
  })

  it('does not ask when the editor itself moves on after saving', async () => {
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save and go' }))
    expect(await screen.findByText('The other page')).toBeInTheDocument()
  })

  it('has the browser ask before the tab closes, only while something is unsaved', async () => {
    const history = createHashHistory()
    onTestFinished(() => { history.destroy() })
    await open(history)
    const closing = (): Event => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event }
    expect(closing().defaultPrevented).toBe(false)
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(closing().defaultPrevented).toBe(true)
  })
})
