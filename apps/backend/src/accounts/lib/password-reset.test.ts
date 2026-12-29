import { describe, expect, it } from 'vitest';
import { resetCodeMail, resetExpiry, resetLive, takenAddressMail } from './password-reset.js';

describe('a password reset', () => {
  it('lasts thirty minutes', () => {
    const now = new Date(10_000);
    const expiresAt = resetExpiry(now);
    expect(resetLive({ expiresAt }, new Date(10_000 + 30 * 60_000 - 1))).toBe(true);
    expect(resetLive({ expiresAt }, new Date(10_000 + 30 * 60_000))).toBe(false);
    expect(resetLive(undefined, now)).toBe(false);
  });

  it('emails its code with what resetting does, and a sign-up of a taken address tells its owner instead', () => {
    const mail = resetCodeMail('123456', { at: '2026-12-29T14:03:00.000Z', address: '203.0.113.4', device: 'Firefox on Linux' });
    expect(mail.text).toContain('123456');
    expect(mail.text).toContain('signs you out everywhere');
    expect(mail.text).toContain('When: 29 December 2026 at 14:03 UTC');
    expect(mail.text).toContain('From: Firefox on Linux, at 203.0.113.4');
    expect(mail.text).toContain('If you did not ask');
    const taken = takenAddressMail('https://app.example.com');
    expect(taken.text).toContain('already has an account');
    expect(taken.text).not.toMatch(/\d{6}/);
  });
});
