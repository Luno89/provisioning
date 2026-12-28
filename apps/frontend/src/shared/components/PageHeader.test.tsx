import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { Button } from './Button'
import { PageHeader } from './PageHeader'

describe('a page\'s header', () => {
  it('names the page and says what it is for in one sentence', () => {
    render(<PageHeader title="Apps" about="Everything running for you, on your machines." />)
    const header = screen.getByRole('banner')
    expect(within(header).getByRole('heading', { level: 1, name: 'Apps' })).toBeInTheDocument()
    expect(within(header).getByText('Everything running for you, on your machines.')).toBeInTheDocument()
  })

  it('shows only its title when that is all it is given', () => {
    render(<PageHeader title="More" />)
    const header = screen.getByRole('banner')
    expect(within(header).getByRole('heading', { level: 1, name: 'More' })).toBeInTheDocument()
    expect(within(header).queryByRole('button')).toBeNull()
    expect(within(header).queryByRole('paragraph')).toBeNull()
  })

  it('has one way back, above the title, that goes where it says', () => {
    const back = vi.fn()
    render(<PageHeader title="Shop ERP" back={{ label: 'Apps', onBack: back }} />)
    const header = screen.getByRole('banner')
    const link = within(header).getByRole('button', { name: 'Back to Apps' })
    expect(link.compareDocumentPosition(within(header).getByRole('heading', { name: 'Shop ERP' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(link)
    expect(back).toHaveBeenCalledTimes(1)
  })

  it('carries the page\'s main action beside the title', () => {
    const add = vi.fn()
    render(<PageHeader title="Apps" action={<Button look="primary" onClick={add}>Add an app</Button>} />)
    fireEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: 'Add an app' }))
    expect(add).toHaveBeenCalledTimes(1)
  })
})
