export interface SocketSession {
  sessionId: string;
  personId: string;
  sessionAt: number;
  until?: number | undefined;
}

export const TOKEN_ASKED_AHEAD_MS = 60_000;

export type After = (ms: number, run: () => void) => () => void;

export interface TokenEnd {
  comes(until: number): void;
  cancel(): void;
}

export function tokenEnd(on: { due: () => void; ended: () => void }, clock: { now: () => number; after: After }): TokenEnd {
  let cancel = (): void => undefined;
  const from = (until: number, ahead: number, run: () => void): void => { cancel = clock.after(Math.max(0, until - ahead - clock.now()), run); };
  return {
    comes: (until) => {
      cancel();
      from(until, TOKEN_ASKED_AHEAD_MS, () => {
        from(until, 0, on.ended);
        on.due();
      });
    },
    cancel: () => { cancel(); },
  };
}

export type SessionEnding = { kind: 'session'; sessionId: string } | { kind: 'person'; personId: string; before: number; except?: string | undefined };

export const endsSocket = (session: SocketSession, ending: SessionEnding): boolean =>
  ending.kind === 'session'
    ? session.sessionId === ending.sessionId
    : session.personId === ending.personId && session.sessionAt < ending.before && session.sessionId !== ending.except;
