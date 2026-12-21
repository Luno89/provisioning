import { describe, expect, it } from 'vitest';
import { REVOKED_SAID, revocationShaped, type AccessRevoked } from './revocations.js';

describe('a person\'s access taken away', () => {
  const event: AccessRevoked = { personId: 'u1', because: 'signed-out-everywhere', at: '2026-10-29T00:00:00.000Z' };

  it('is read from elsewhere only when it names a person, a time and a reason Koala gives', () => {
    expect(revocationShaped(event)).toBe(true);
    expect(revocationShaped({ ...event, because: 'account-removed' })).toBe(true);
    expect(revocationShaped({ ...event, because: 'removed-from-shared-project' })).toBe(false);
    expect(revocationShaped({ ...event, because: 'bored' })).toBe(false);
    expect(revocationShaped({ ...event, because: 'locked' })).toBe(false);
    expect(revocationShaped({ ...event, at: 'yesterday' })).toBe(false);
    expect(revocationShaped({ ...event, personId: '' })).toBe(false);
  });

  it('reads a removal from a project only when it names the project', () => {
    expect(revocationShaped({ ...event, because: 'removed-from-project', projectId: 'p1' })).toBe(true);
    expect(revocationShaped({ ...event, because: 'removed-from-project' })).toBe(false);
    expect(revocationShaped({ ...event, because: 'removed-from-project', projectId: '' })).toBe(false);
  });

  it('reads a removal from an app only when it names the app', () => {
    expect(revocationShaped({ ...event, because: 'removed-from-app', appId: 'dep-shop' })).toBe(true);
    expect(revocationShaped({ ...event, because: 'removed-from-app' })).toBe(false);
    expect(revocationShaped({ ...event, because: 'removed-from-app', projectId: 'p1' })).toBe(false);
    expect(REVOKED_SAID['removed-from-app']).toBe('the app was no longer shared with them');
  });

  it('reads a role lowered on an app only when it names the app', () => {
    expect(revocationShaped({ ...event, because: 'app-role-lowered', appId: 'dep-shop' })).toBe(true);
    expect(revocationShaped({ ...event, because: 'app-role-lowered' })).toBe(false);
    expect(REVOKED_SAID['app-role-lowered']).toBe('their role on the app was lowered');
  });
});
