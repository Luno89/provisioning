import { principalThroughRoot } from '../middleware/auth.js';
import type { BrowserSessions } from '../services/BrowserSessions.js';
import type { SessionSockets } from '../services/SessionSockets.js';

export function socketsFollowRenewals(sessions: Pick<BrowserSessions, 'onRenewed'>, sockets: Pick<SessionSockets, 'renewed'>): void {
  sessions.onRenewed((sessionId, person) => sockets.renewed(sessionId, principalThroughRoot(person)));
}
