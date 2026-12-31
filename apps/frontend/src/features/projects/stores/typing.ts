import { create } from 'zustand'
import type { TypingIn } from '../api/presence'

interface TypingState {
  typing: TypingIn[]
  heard: (typing: TypingIn[]) => void
}

export const useTypingStore = create<TypingState>((set) => ({
  typing: [],
  heard: (typing) => set({ typing }),
}))
