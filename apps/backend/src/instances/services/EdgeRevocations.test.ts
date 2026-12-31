import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { EdgeRevocations } from './EdgeRevocations.js';

afterEach(() => { vi.useRealTimers(); });

describe('what the edge remembers was revoked', () => {
  it('keeps when a person\'s access was revoked, from the revocation\'s own time, and nothing for anyone else', async () => {
    const edge = new EdgeRevocations(memoryDatabase());
    await edge.recordUserRevocation({ personId: 'p1', because: 'signed-out-everywhere', at: '2026-12-11T09:00:00.000Z' });
    expect(await edge.userRevokedAt('p1')).toBe(Date.parse('2026-12-11T09:00:00.000Z'));
    expect(await edge.userRevokedAt('p2')).toBe(0);
  });

  it('keeps the latest revocation of a person when an older one reaches it after', async () => {
    const edge = new EdgeRevocations(memoryDatabase());
    await edge.recordUserRevocation({ personId: 'p1', because: 'signed-out-everywhere', at: '2026-12-11T09:00:00.000Z' });
    await edge.recordUserRevocation({ personId: 'p1', because: 'role-narrowed', projectId: 'p', at: '2026-12-11T08:00:00.000Z' });
    expect(await edge.userRevokedAt('p1')).toBe(Date.parse('2026-12-11T09:00:00.000Z'));
  });

  it('counts a revocation whose time cannot be read from the moment it is heard', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-11T10:00:00.000Z') });
    const edge = new EdgeRevocations(memoryDatabase());
    await edge.recordUserRevocation({ personId: 'p1', because: 'password-or-2fa', at: 'not a time' });
    expect(await edge.userRevokedAt('p1')).toBe(Date.parse('2026-12-11T10:00:00.000Z'));
  });

  it('refuses an app\'s client once it is revoked, and no other', async () => {
    const edge = new EdgeRevocations(memoryDatabase());
    await edge.recordClientRevocation('app-sso-1');
    expect(await edge.isClientRevoked('app-sso-1')).toBe(true);
    expect(await edge.isClientRevoked('app-sso-2')).toBe(false);
  });

  it('refuses one sign-in once root says it ended, and no other of the same person', async () => {
    const edge = new EdgeRevocations(memoryDatabase());
    await edge.recordSignInEnded('sign-in-1');
    expect([await edge.signInEnded('sign-in-1'), await edge.signInEnded('sign-in-2')]).toEqual([true, false]);
  });
});
