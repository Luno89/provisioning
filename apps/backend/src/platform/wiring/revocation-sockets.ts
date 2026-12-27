import { sessionsRevokedBy, type BrowserSessionsOf } from '../lib/browser-session.js';
import type { SessionEnding } from '../lib/session-sockets.js';
import type { AccessRevocations } from '../services/AccessRevocations.js';

export function socketsEndAfterSessions(
  revocations: Pick<AccessRevocations, 'listen'>,
  sessions: { endOf(of: BrowserSessionsOf): Promise<unknown> },
  sockets: { end(ending: SessionEnding): number },
): void {
  revocations.listen(async (revoked) => {
    await sessions.endOf(sessionsRevokedBy(revoked));
    sockets.end({ kind: 'person', personId: revoked.personId, before: Date.parse(revoked.at), except: revoked.kept?.session });
  });
}
