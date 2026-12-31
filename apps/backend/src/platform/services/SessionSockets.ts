import { endsSocket, type SessionEnding, type SocketSession } from '../lib/session-sockets.js';
import type { Principal } from '../lib/permissions.js';

export interface ClosableSocket {
  id: string;
  disconnect(close?: boolean): unknown;
}

export type SessionRenewed = (principal: Principal) => void;

export class SessionSockets {
  private readonly open = new Map<string, { socket: ClosableSocket; session: SocketSession; renewed?: SessionRenewed }>();

  get size(): number {
    return this.open.size;
  }

  track(socket: ClosableSocket, session: SocketSession): void {
    this.open.set(socket.id, { ...this.open.get(socket.id), socket, session });
  }

  follow(socketId: string, renewed: SessionRenewed): void {
    const held = this.open.get(socketId);
    if (held) held.renewed = renewed;
  }

  forget(socketId: string): void {
    this.open.delete(socketId);
  }

  end(ending: SessionEnding): number {
    let closed = 0;
    for (const [id, { socket, session }] of this.open) {
      if (!endsSocket(session, ending)) continue;
      this.open.delete(id);
      socket.disconnect(true);
      closed += 1;
    }
    return closed;
  }

  renewed(sessionId: string, principal: Principal): number {
    let moved = 0;
    for (const { session, renewed } of this.open.values()) {
      if (session.sessionId !== sessionId || !renewed) continue;
      renewed(principal);
      moved += 1;
    }
    return moved;
  }
}
