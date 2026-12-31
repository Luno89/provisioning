import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useShellStore } from '../../platform/stores/shell'
import { MachineRent } from './MachineRent'

vi.mock('../../infrastructure/components/VpsCatalog', () => ({ default: () => <p data-testid="server-prices">prices</p> }))
vi.mock('../../infrastructure/components/HostKoala', () => {
  const HostKoala = () => <p data-testid="host-koala">host</p>
  return { HostKoala, default: HostKoala }
})

const as = (permissions: Record<string, boolean>) => useShellStore.setState({ user: { id: 'u', email: 'u@example.com', permissions } as never })

describe('renting a server', () => {
  beforeEach(() => as({ use: true }))

  it('is a page of its own under Machines, with what servers cost and how one becomes a machine', () => {
    const onBack = vi.fn()
    render(<MachineRent onBack={onBack} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Rent a server' })).toBeInTheDocument()
    expect(screen.getByText(/One you rent becomes a machine when you add it under Machines/)).toBeInTheDocument()
    expect(screen.getByTestId('server-prices')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Machines' }))
    expect(onBack).toHaveBeenCalled()
  })

  it('offers hosting Koala on a server to the operator, and to nobody else', () => {
    const { unmount } = render(<MachineRent onBack={vi.fn()} />)
    expect(screen.queryByTestId('host-koala')).toBeNull()
    unmount()
    as({ use: true, administer: true })
    render(<MachineRent onBack={vi.fn()} />)
    expect(screen.getByTestId('host-koala')).toBeInTheDocument()
  })
})
