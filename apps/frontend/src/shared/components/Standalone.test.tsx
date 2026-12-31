import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { Standalone } from './Standalone'

describe('a page that stands outside the menu', () => {
  it('carries Koala\'s mark and name, its own title as the one heading, what it is for, its content and its foot', () => {
    render(<Standalone title="Shared with you" about="What people have invited you to." foot={<a href="#/out">Sign out</a>} testId="alone"><p>the content</p></Standalone>)
    const page = screen.getByTestId('alone')
    expect(within(page).getByRole('img', { name: /^Koala/ })).toBeInTheDocument()
    expect(within(page).getByText('Koala')).toBeInTheDocument()
    expect(within(page).getAllByRole('heading')).toHaveLength(1)
    expect(within(page).getByRole('heading', { level: 1, name: 'Shared with you' })).toBeInTheDocument()
    expect(within(page).getByText('What people have invited you to.')).toBeInTheDocument()
    expect(within(page).getByText('the content')).toBeInTheDocument()
    expect(within(within(page).getByRole('contentinfo')).getByRole('link', { name: 'Sign out' })).toBeInTheDocument()
  })

  it('has no foot when it is given none, and puts its action beside the title', () => {
    render(<Standalone title="Koala admin" action={<button type="button">Sign out</button>}><p>x</p></Standalone>)
    expect(screen.queryByRole('contentinfo')).toBeNull()
    expect(within(screen.getByRole('banner')).getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
  })
})
