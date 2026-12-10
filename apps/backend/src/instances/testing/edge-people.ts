import type { Database, Principal, UserMetadata } from '../../platform/index.js';

export const edgeOwner: UserMetadata = {
  id: 'owner-1',
  email: 'alice@example.com',
  emailVerified: true,
  passwordHash: '',
  roles: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  twoFactorEnabled: false,
};

export const edgeClaims = { role: 'instance' as const, instanceOwnerId: edgeOwner.id };

export const signInOwnerSession = (db: Pick<Database, 'platform'>, sid: string, user: UserMetadata, principal: Principal): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    db.platform.browserSessions().set(sid, {
      cookie: { originalMaxAge: 60_000, expires: new Date(Date.now() + 60_000), path: '/' },
      person: {
        sub: user.id,
        email: user.email,
        claims: principal.claims,
        tokens: { access: 'a', refresh: 'r', id: 'i' },
        accessExp: Date.now() + 60_000,
        sessionAt: Date.now(),
      },
    } as never, (err) => (err ? reject(err) : resolve()));
  });
