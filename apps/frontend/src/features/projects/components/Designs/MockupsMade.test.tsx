import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MockupsMade } from './MockupsMade'
import * as designsApi from '../../api/designs'
import type { ProjectDesign } from '../../api/designs'
import { saysItCouldNotRead } from '../../../../test/read-failed'

vi.mock('../../api/designs', async (orig) => ({ ...(await orig<typeof designsApi>()), getDesigns: vi.fn(), getDesignPages: vi.fn(async () => [{ name: 'Sign in', html: '<h1>Sign in here</h1>' }]) }))

const at = '2026-12-28T09:33:00Z'
const version = { number: 1, by: 'Koala', at, pages: ['Sign in', 'Orders', 'Account'] }
const portal: ProjectDesign = { id: 'd1', title: 'Portal', conversationId: 'c1', room: 'c1', roomTitle: 'Portal talk', stands: 'waiting', createdAt: at, updatedAt: at, options: [{ id: 'o1', name: 'Green', versions: [version] }, { id: 'o2', name: 'White', versions: [{ ...version, pages: ['Sign in'] }] }] }

const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MockupsMade projectId="p1" approves={false} edits /></QueryClientProvider>,
)
const rows = async () => within(await screen.findByRole('list', { name: 'Mockups Koala made' })).getAllByRole('listitem')

beforeEach(() => { vi.mocked(designsApi.getDesigns).mockReset().mockResolvedValue([portal]) })

describe('the mockups Koala made, among a project\'s files', () => {
  it('lists each option with its pages, when it was made and where it waits, and opens it and its room', async () => {
    show()
    const [green, white] = await rows()
    expect(green).toHaveTextContent(/^Portal, Green3 pages · .*2026.* · waiting for a yes in Portal talk/)
    expect(white).toHaveTextContent('1 page')
    expect(within(green!).getByRole('link', { name: 'Open the room of Portal, Green' })).toHaveAttribute('href', '#/projects/p1/talk/c1')
    fireEvent.click(within(green!).getByRole('button', { name: 'Open Portal, Green' }))
    const opened = within(await screen.findByRole('dialog', { name: 'Portal' }))
    expect(await opened.findByRole('button', { name: 'Edit' })).toBeEnabled()
    fireEvent.click(opened.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog', { name: 'Portal' })).toBeNull()
  })

  it('says which was approved, by whom and whether its story is being built, that the other was not chosen, and leads to no room that is gone', async () => {
    const { room: _gone, ...left } = portal
    vi.mocked(designsApi.getDesigns).mockResolvedValue([{ ...left, stands: 'approved', story: { id: 'l1', title: 'Portal', status: 'running' }, approval: { optionId: 'o1', version: 1, by: 'bo@example.com', at, canTakeBack: false } }])
    show()
    const [green, white] = await rows()
    expect(green).toHaveTextContent('approved by bo@example.com, being built')
    expect(white).toHaveTextContent('not chosen')
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('says so when they could not be read, showing none, and lists them once they are', async () => {
    vi.mocked(designsApi.getDesigns).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    show()
    await screen.findByRole('alert')
    expect(screen.queryByText('Mockups Koala made')).toBeNull()
    await saysItCouldNotRead('designs', 'Request failed with status code 502', rows)
  })
})
