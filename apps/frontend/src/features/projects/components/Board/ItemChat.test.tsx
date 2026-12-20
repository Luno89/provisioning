import { describe, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ItemChat } from './ItemChat'
import { saysItCouldNotRead } from '../../../../test/read-failed'

vi.mock('../../../engine', async (orig) => ({ ...(await orig<typeof import('../../../engine')>()), ChatSurface: ({ conversationId }: { conversationId: string }) => <div data-testid="chat">{conversationId}</div> }))
vi.mock('../../api/item-chats', async (orig) => ({ ...(await orig<typeof import('../../api/item-chats')>()), openItemChat: vi.fn() }))
const { openItemChat } = await import('../../api/item-chats')

describe('a story\'s or feature\'s own chat', () => {
  it('says it could not open the chat, with Try again, and opens it once Koala answers', async () => {
    vi.mocked(openItemChat).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({ id: 'chat-l1' } as never)
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ItemChat kind="story" id="l1" intro={null} /></QueryClientProvider>)
    await saysItCouldNotRead('chat about this story', 'Request failed with status code 502', () => screen.findByTestId('chat'))
  })
})
