import { describe, expect, it } from 'vitest';
import { sessionsListed } from './browser-session.js';

describe('a person\'s sessions as they see them', () => {
  it('puts the asking session first, then the newest, and the ones that recorded nothing last, showing no id', () => {
    const listed = sessionsListed([
      { id: 'old', held: {} },
      { id: 'phone', held: { signedInFrom: { address: '192.0.2.8', device: 'Safari on iPhone or iPad', at: 100 } } },
      { id: 'here', held: { signedInFrom: { address: '203.0.113.4', device: 'Firefox on Linux', at: 50 } } },
      { id: 'tablet', held: { signedInFrom: { address: '192.0.2.9', device: 'Chrome on Android', at: 300 } } },
    ], 'here');
    expect(listed).toEqual([
      { current: true, address: '203.0.113.4', device: 'Firefox on Linux', signedInAt: 50 },
      { current: false, address: '192.0.2.9', device: 'Chrome on Android', signedInAt: 300 },
      { current: false, address: '192.0.2.8', device: 'Safari on iPhone or iPad', signedInAt: 100 },
      { current: false, address: null, device: null, signedInAt: null },
    ]);
  });

  it('says a session recorded no address when the request named none, keeping the browser it was', () => {
    expect(sessionsListed([{ id: 'x', held: { signedInFrom: { device: 'Edge on Windows', at: 1 } } }], undefined))
      .toEqual([{ current: false, address: null, device: 'Edge on Windows', signedInAt: 1 }]);
  });
});
