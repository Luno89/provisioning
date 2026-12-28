import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import WaitingPanel from './WaitingPanel'

const read = { data: [], isError: false, error: null, dataUpdatedAt: 0, refetch: vi.fn() }
const unread = { ...read, data: undefined, isError: true, error: new Error('Request failed with status code 502') }

const panel = (count: number, query: typeof read | typeof unread) => render(
  <WaitingPanel title="Proposed tests" what="proposed checks" query={query as never} count={count}><p>what waits</p></WaitingPanel>,
)

describe('a panel of what waits for the person', () => {
  it('shows nothing at all when nothing waits', () => {
    expect(panel(0, read).container).toBeEmptyDOMElement()
  })

  it('counts what waits and shows it', () => {
    panel(2, read)
    expect(screen.getByRole('heading', { name: 'Proposed tests (2)' })).toBeInTheDocument()
    expect(screen.getByText('what waits')).toBeInTheDocument()
  })

  it('says it could not be read, and not that something waits', () => {
    panel(0, unread)
    expect(screen.getByRole('alert')).toHaveTextContent('proposed checks')
    expect(screen.queryByRole('heading')).toBeNull()
    expect(screen.queryByText('what waits')).toBeNull()
  })

  it('says it could not be read beside what is known to wait', () => {
    panel(1, unread)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByText('what waits')).toBeInTheDocument()
  })
})
