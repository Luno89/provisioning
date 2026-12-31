import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AppAt } from './AppAt'
import type { Deployment } from '../types/deployment'

vi.mock('./AppPage/index', () => ({
  default: ({ deployment, tab }: { deployment: Deployment; tab: string }) => <p data-testid="app-page-of">{deployment.name} {tab}</p>,
}))

const books: Deployment = { id: 'books', name: 'Books', appType: 'audiobookshelf', clusterId: 'c1', status: 'running' }

const show = (id: string, read: boolean, deployments: Deployment[] = [books]) => {
  const onBack = vi.fn()
  render(<AppAt id={id} tab="logs" deployments={deployments} read={read} clusters={[]} onTab={vi.fn()} onBack={onBack} />)
  return { onBack, user: userEvent.setup() }
}

describe('the page at an app\'s address', () => {
  it('is that app\'s, on the tab the address names', () => {
    show('books', true)
    expect(screen.getByTestId('app-page-of')).toHaveTextContent('Books logs')
  })

  it('says the apps are being read until they are, never that the app is gone', () => {
    show('books', false, [])
    expect(screen.getByRole('status')).toHaveTextContent('Reading your apps…')
    expect(screen.queryByText(/There is no app/)).toBeNull()
  })

  it('says there is no app at an address none has, and goes back to Apps', async () => {
    const { onBack, user } = show('gone', true)
    expect(screen.getByRole('heading', { level: 1, name: 'No app here' })).toBeInTheDocument()
    expect(screen.getByText('There is no app at this address. It was removed, or the address is not one Koala gave.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Back to Apps' }))
    expect(onBack).toHaveBeenCalled()
  })
})
