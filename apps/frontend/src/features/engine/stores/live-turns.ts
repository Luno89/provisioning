import { create } from 'zustand';
import { reduceUnifiedFrames, emptyChatRenderState, type ChatRenderState } from '../lib/chat-unified-reducer.js';

export type TurnStatus = 'streaming' | 'done' | 'error';

export interface LiveTurn {
  renderState: ChatRenderState;
  status: TurnStatus;
}

export const conversationTurnKey = (conversationId: string): string => `conversation:${conversationId}`;
export const branchTurnKey = (branchId: string): string => `branch:${branchId}`;

interface LiveTurnsState {
  turns: Record<string, LiveTurn>;
  start: (key: string) => void;
  applyFrame: (key: string, frame: unknown) => ChatRenderState;
  finish: (key: string, status: 'done' | 'error') => void;
}

export const useLiveTurnsStore = create<LiveTurnsState>((set, get) => ({
  turns: {},

  start: (key) => set((s) => ({
    turns: { ...s.turns, [key]: { renderState: emptyChatRenderState, status: 'streaming' } },
  })),

  applyFrame: (key, frame) => {
    const current = get().turns[key];
    const prevState = current?.renderState ?? emptyChatRenderState;
    const nextState = reduceUnifiedFrames(prevState, frame as never);
    set((s) => ({
      turns: { ...s.turns, [key]: { renderState: nextState, status: 'streaming' } },
    }));
    return nextState;
  },

  finish: (key, status) => set((s) => {
    const current = s.turns[key];
    if (!current) return s;
    return { turns: { ...s.turns, [key]: { ...current, status } } };
  }),
}));
