import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { TreeConversationsPanel } from './TreeConversationsPanel.js'
import * as chatPackApi from '../../../engine/api/chat-pack.js'

vi.mock('../../../engine/api/chat-pack.js', async (importOriginal) => ({
  ...(await importOriginal<typeof chatPackApi>()),
  listChatConversations: vi.fn(),
}))

describe('TreeConversationsPanel', () => {
  it('lists only the conversations about this tree, and opens or starts one', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([
      { id: 'c1', title: 'Add metrics', treeId: 't1' },
      { id: 'c2', title: 'Elsewhere', treeId: 't2' },
      { id: 'c3', title: 'Unbound' },
    ])
    const onSelect = vi.fn()
    const onNew = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TreeConversationsPanel binding={{ treeId: 't1' }} selected={{ kind: 'tree', id: 't1' }} onSelect={onSelect} onNew={onNew} />
      </QueryClientProvider>,
    )

    fireEvent.click(await screen.findByText('Add metrics'))
    expect(onSelect).toHaveBeenCalledWith('c1')
    expect(screen.queryByText('Elsewhere')).toBeNull()
    expect(screen.queryByText('Unbound')).toBeNull()
    fireEvent.click(screen.getByText('New conversation'))
    expect(onNew).toHaveBeenCalled()
  })

  it('says the Koala could not read the conversations instead of saying there are none, and lists them once it answers again', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockRejectedValueOnce(new Error('Request failed with status code 500'))
      .mockResolvedValue([{ id: 'c1', title: 'Add metrics', treeId: 't1' }])
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TreeConversationsPanel binding={{ treeId: 't1' }} selected={{ kind: 'tree', id: 't1' }} onSelect={vi.fn()} />
      </QueryClientProvider>,
    )

    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its conversations: Request failed with status code 500')
    expect(screen.queryByText('No conversations here yet.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Add metrics')).toBeInTheDocument()
  })

  it('lists a project\'s conversations, and offers no new one when told not to', async () => {
    vi.mocked(chatPackApi.listChatConversations).mockResolvedValue([
      { id: 'c1', title: 'About the project', projectId: 'p1' },
      { id: 'c2', title: 'About a tree', treeId: 't1' },
    ])
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TreeConversationsPanel binding={{ projectId: 'p1' }} selected={{ kind: 'tree', id: '' }} onSelect={vi.fn()} />
      </QueryClientProvider>,
    )

    expect(await screen.findByText('About the project')).toBeTruthy()
    expect(screen.queryByText('About a tree')).toBeNull()
    expect(screen.queryByText('New conversation')).toBeNull()
  })
})
