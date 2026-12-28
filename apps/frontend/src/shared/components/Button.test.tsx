import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { Button } from './Button'

describe('a button', () => {
  it('does what it is pressed for, and is quiet unless told otherwise', () => {
    const pressed = vi.fn()
    render(<Button onClick={pressed}>Manage</Button>)
    const button = screen.getByRole('button', { name: 'Manage' })
    fireEvent.click(button)
    expect(pressed).toHaveBeenCalledTimes(1)
    expect(button).toHaveAttribute('type', 'button')
    expect(button.className).toContain('border-[var(--bark-600)]')
    expect(button.className).not.toContain('bg-[var(--leaf-stem)]')
    expect(button.className).not.toContain('text-red-400')
  })

  it('is green for a page\'s main action', () => {
    render(<Button look="primary" onClick={() => undefined}>Add an app</Button>)
    expect(screen.getByRole('button', { name: 'Add an app' }).className).toContain('bg-[var(--leaf-stem)]')
  })

  it('is outlined in red only for removing', () => {
    render(<Button look="danger" onClick={() => undefined}>Remove</Button>)
    const button = screen.getByRole('button', { name: 'Remove' })
    expect(button.className).toContain('text-red-400')
    expect(button.className).not.toContain('bg-[var(--leaf-stem)]')
  })

  it('is named by its label where its words alone would not say what it acts on', () => {
    render(<Button label="Manage Shop ERP" onClick={() => undefined}>Manage</Button>)
    expect(screen.getByRole('button', { name: 'Manage Shop ERP' })).toHaveTextContent('Manage')
  })

  it('does nothing while it is disabled', () => {
    const pressed = vi.fn()
    render(<Button disabled onClick={pressed}>Clear</Button>)
    const button = screen.getByRole('button', { name: 'Clear' })
    fireEvent.click(button)
    expect(button).toBeDisabled()
    expect(pressed).not.toHaveBeenCalled()
  })

  it('is smaller inside a row or a card than in a page\'s header', () => {
    render(<><Button small onClick={() => undefined}>Open</Button><Button onClick={() => undefined}>Add</Button></>)
    expect(screen.getByRole('button', { name: 'Open' }).className).toContain('text-xs')
    expect(screen.getByRole('button', { name: 'Add' }).className).toContain('text-[13px]')
  })

  it('sends the form it is in when it is the form\'s own button', () => {
    const sent = vi.fn((event: React.FormEvent) => event.preventDefault())
    render(<form onSubmit={sent}><Button submit look="primary">Save</Button></form>)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(sent).toHaveBeenCalledTimes(1)
  })
})
