import { describe, expect, it } from 'vitest';
import type { BrowserPerson } from '../lib/browser-session.js';
import type { Principal } from '../lib/permissions.js';
import { BrowserSessions } from '../services/BrowserSessions.js';
import { SessionSockets } from '../services/SessionSockets.js';
import { memoryDatabase } from '../testing/memory-database.js';
import { socketsFollowRenewals } from './renewal-sockets.js';

const signedIn = (sub: string, claims: BrowserPerson['claims']): BrowserPerson => ({
  sub, email: `${sub}@example.com`, claims, sessionAt: 1, accessExp: 2, rootSid: `root-of-${sub}`, tokens: { access: 'a', refresh: `refresh-${sub}`, id: 'i' },
});

describe('a person\'s open tabs when what they may do here changes', () => {
  it('act at once as the person root now says they are, and no one else\'s tab does', async () => {
    const store = memoryDatabase().platform;
    const sessions = new BrowserSessions({ store, secret: 'renewal-sockets-key', securedFor: () => false });
    const sockets = new SessionSockets();
    const heard: Record<string, Principal[]> = { bo: [], cy: [] };
    for (const sub of ['bo', 'cy']) {
      await new Promise<void>((resolve, reject) => {
        store.browserSessions().set(`session-${sub}`, { cookie: { originalMaxAge: 60_000, expires: new Date(Date.now() + 60_000).toISOString() }, person: signedIn(sub, [{ role: 'person' }]) } as never, (err) => (err ? reject(err as Error) : resolve()));
      });
      sockets.track({ id: `tab-${sub}`, disconnect: () => undefined }, { sessionId: `session-${sub}`, personId: sub, sessionAt: 1 });
      sockets.follow(`tab-${sub}`, (principal) => heard[sub]!.push(principal));
    }
    socketsFollowRenewals(sessions, sockets);

    const now: BrowserPerson['claims'] = [{ role: 'person' }, { role: 'collaborator', project: 'p1' }];
    expect(await sessions.renewOf('bo', { renew: async () => signedIn('bo', now) })).toMatchObject({ renewed: ['session-bo'] });

    expect(heard).toEqual({ bo: [{ kind: 'person', id: 'bo', claims: now }], cy: [] });
  });
});
