import { describe, expect, it } from 'vitest';
import { AccessRevocations } from '../services/AccessRevocations.js';
import type { SessionEnding } from '../lib/session-sockets.js';
import { socketsEndAfterSessions } from './revocation-sockets.js';

describe('a person\'s connections when their access is revoked', () => {
  it('close only once their sessions have ended, so a tab that reconnects at once finds its session gone', async () => {
    const revocations = new AccessRevocations();
    const done: string[] = [];
    let sessionsEnded!: () => void;
    const ending = new Promise<void>((ended) => { sessionsEnded = ended; });
    socketsEndAfterSessions(revocations,
      { endOf: async (of) => { done.push(`sessions of ${'sub' in of ? of.sub : of.rootSid} ending, all but ${'sub' in of ? String(of.except) : ''}`); await ending; done.push('sessions ended'); return []; } },
      { end: (closing: SessionEnding) => { done.push(`sockets of ${'personId' in closing ? closing.personId : ''} closed`); return 1; } });

    const revoking = revocations.revoked({ personId: 'ann', because: 'signed-out-everywhere', at: '2026-12-02T10:00:00.000Z', kept: { session: 'this-tab', rootSid: 'root-of-this-tab' } });
    await new Promise((settled) => setImmediate(settled));
    expect(done).toEqual(['sessions of ann ending, all but this-tab']);
    sessionsEnded();
    await revoking;
    expect(done).toEqual(['sessions of ann ending, all but this-tab', 'sessions ended', 'sockets of ann closed']);
  });
});
