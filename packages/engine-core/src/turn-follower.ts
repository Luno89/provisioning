export interface TurnEntry {
  turnId: string
  seq: number
}

export type TurnRead<Entry extends TurnEntry> = Entry[] | { entries: Entry[]; through: number }

export function createTurnFollower<Entry extends TurnEntry>(read: (turnId: string, after: number) => Promise<TurnRead<Entry>>) {
  type Apply = (entry: Entry) => void

  interface Followed {
    lastSeq: number
    catchingUp: Promise<void> | null
    held: Entry[]
  }

  const turns = new Map<string, Followed>()

  const applyInOrder = (turn: Followed, entries: readonly Entry[], apply: Apply): boolean => {
    for (const entry of [...entries].sort((a, b) => a.seq - b.seq)) {
      if (entry.seq <= turn.lastSeq) continue
      if (entry.seq !== turn.lastSeq + 1) return false
      apply(entry)
      turn.lastSeq = entry.seq
    }
    return true
  }

  const catchUp = (turnId: string, apply: Apply): Promise<void> => {
    const turn = turns.get(turnId)
    if (!turn) return Promise.resolve()
    if (turn.catchingUp) return turn.catchingUp
    const run = async () => {
      try {
        let whole = false
        while (!whole) {
          const got = await read(turnId, turn.lastSeq)
          if (Array.isArray(got)) {
            applyInOrder(turn, got, apply)
          } else {
            for (const entry of [...got.entries].sort((a, b) => a.seq - b.seq)) {
              if (entry.seq <= turn.lastSeq) continue
              apply(entry)
              turn.lastSeq = entry.seq
            }
            turn.lastSeq = Math.max(turn.lastSeq, got.through)
          }
          whole = applyInOrder(turn, turn.held.splice(0, turn.held.length), apply)
        }
      } finally {
        turn.catchingUp = null
      }
    }
    turn.catchingUp = run()
    return turn.catchingUp
  }

  return {
    follow(turnId: string, apply: Apply): Promise<void> {
      if (!turns.has(turnId)) turns.set(turnId, { lastSeq: 0, catchingUp: null, held: [] })
      return catchUp(turnId, apply)
    },
    following: (turnId: string): boolean => turns.has(turnId),
    forget(turnId: string): void {
      turns.delete(turnId)
    },
    receive(entry: Entry, apply: Apply): void {
      const turn = turns.get(entry.turnId)
      if (!turn) return
      if (turn.catchingUp) {
        turn.held.push(entry)
        return
      }
      if (!applyInOrder(turn, [entry], apply)) {
        turn.held.push(entry)
        void catchUp(entry.turnId, apply)
      }
    },
    catchUp,
    followed: (): string[] => [...turns.keys()],
  }
}
