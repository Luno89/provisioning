import { create } from 'zustand'

export interface Sought {
  conversationId: string
  messageId: string
}

interface SoughtState {
  sought: (Sought & { time: number }) | null
  times: number
  look: (sought: Sought) => void
  shown: () => void
}

export const useSoughtStore = create<SoughtState>((set) => ({
  sought: null,
  times: 0,
  look: (sought) => set(({ times }) => ({ sought: { ...sought, time: times + 1 }, times: times + 1 })),
  shown: () => set({ sought: null }),
}))

export const lookAtMessage = (sought: Sought): void => useSoughtStore.getState().look(sought)
