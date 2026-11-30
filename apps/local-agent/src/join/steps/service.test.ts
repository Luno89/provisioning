import { describe, expect, it } from 'vitest';
import { activeSince } from './service.js';

describe('when the machine\'s service last started, as systemctl says it', () => {
  it('reads the UTC time systemd 247 and later print, in seconds', () => {
    expect(activeSince('Mon 2026-11-30 17:51:02 UTC')).toBe(Date.UTC(2026, 10, 30, 17, 51, 2) / 1000);
  });

  it('is unknown when systemd names no time', () => {
    expect(activeSince('')).toBeUndefined();
    expect(activeSince('n/a')).toBeUndefined();
  });
});
