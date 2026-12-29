import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as chatPackApi from '../api/chat-pack'
import { askKoala, useAskedStore } from './asked'

vi.mock('../api/chat-pack', async (orig) => ({
  ...(await orig<typeof chatPackApi>()),
  createChatConversation: vi.fn(),
}))

describe('asking Koala from outside a chat', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAskedStore.setState({ asked: null })
  })

  it('makes a conversation of its own for what was asked and holds the words for it', async () => {
    vi.mocked(chatPackApi.createChatConversation).mockResolvedValue({ id: 'c9', title: 'New conversation', messages: [] } as never)
    expect(await askKoala('Is anything of mine not working?')).toBe('c9')
    expect(chatPackApi.createChatConversation).toHaveBeenCalledWith('New conversation')
    expect(useAskedStore.getState().asked).toEqual({ conversationId: 'c9', text: 'Is anything of mine not working?' })
  })

  it('holds nothing when the conversation could not be made, and says why', async () => {
    vi.mocked(chatPackApi.createChatConversation).mockRejectedValue(new Error('Request failed with status code 503'))
    await expect(askKoala('hello')).rejects.toThrow('Request failed with status code 503')
    expect(useAskedStore.getState().asked).toBeNull()
  })

  it('gives the words once, to the conversation they were asked for', () => {
    useAskedStore.setState({ asked: { conversationId: 'c9', text: 'hello' } })
    expect(useAskedStore.getState().take('c1')).toBeUndefined()
    expect(useAskedStore.getState().take('c9')).toBe('hello')
    expect(useAskedStore.getState().take('c9')).toBeUndefined()
  })
})
