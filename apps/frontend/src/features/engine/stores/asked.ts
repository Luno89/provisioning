import { create } from 'zustand'
import { createChatConversation } from '../api/chat-pack'

export interface Asked {
  conversationId: string
  text: string
}

interface AskedState {
  asked: Asked | null
  hold: (asked: Asked) => void
  take: (conversationId: string) => string | undefined
}

export const useAskedStore = create<AskedState>((set, get) => ({
  asked: null,
  hold: (asked) => set({ asked }),
  take: (conversationId) => {
    const asked = get().asked
    if (asked?.conversationId !== conversationId) return undefined
    set({ asked: null })
    return asked.text
  },
}))

export async function askKoala(text: string): Promise<string> {
  const conversation = await createChatConversation('New conversation')
  useAskedStore.getState().hold({ conversationId: conversation.id, text })
  return conversation.id
}
