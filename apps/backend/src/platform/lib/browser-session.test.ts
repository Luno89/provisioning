import { describe, expect, it } from 'vitest';
import { sameClaims, sessionsListed } from './browser-session.js';

describe('whether a renewal changed what a person may do here', () => {
  it('sees the same claims in any order as unchanged, and one more, one fewer or another project as changed', () => {
    const onP1 = [{ role: 'person' as const }, { role: 'collaborator' as const, project: 'p1' }];
    expect(sameClaims(onP1, [...onP1].reverse())).toBe(true);
    expect(sameClaims(onP1, [...onP1, { role: 'collaborator', project: 'p2' }])).toBe(false);
    expect(sameClaims(onP1, [{ role: 'person' }])).toBe(false);
    expect(sameClaims(onP1, [{ role: 'person' }, { role: 'collaborator', project: 'p2' }])).toBe(false);
  });
});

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
