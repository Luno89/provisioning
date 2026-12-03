import { describe, expect, it } from 'vitest';
import { refusedForNow, tryAgainAfterRefusal } from './socket-again.js';

describe('a socket refused at its door', () => {
  it('is asked again only when the server said it refuses only for now', () => {
    expect(tryAgainAfterRefusal(refusedForNow('Koala could not look up this machine just now'))).toBe(true);
    expect(refusedForNow('Koala could not look up this machine just now').message).toBe('Koala could not look up this machine just now');
    expect(tryAgainAfterRefusal(new Error('Unauthorized'))).toBe(false);
    expect(tryAgainAfterRefusal(Object.assign(new Error('Unauthorized'), { data: { tryAgain: false } }))).toBe(false);
    expect(tryAgainAfterRefusal('Unauthorized')).toBe(false);
  });
});
