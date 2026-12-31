import { describe, expect, it } from 'vitest';
import { eventSaid, eventView, keptUntil, mailedTo, onOneLine, securityMail, SECURITY_EVENT_KINDS, SECURITY_EVENTS_KEPT_DAYS, signedFromGiven, twoFactorChanged, type SecurityEvent, type SecurityEventKind } from './security-events.js';

const event = (kind: SecurityEventKind, extra: Partial<SecurityEvent> = {}): SecurityEvent => ({ id: 'e1', ownerId: 'ann', kind, at: '2026-12-29T14:03:20.000Z', address: '203.0.113.4', device: 'Firefox on Linux', ...extra });
const to = (extra: Partial<Parameters<typeof securityMail>[1]> = {}) => ({ rootUrl: 'https://koala.example', hasPassword: true, to: 'ann@example.com', ...extra });

const FULL: Record<SecurityEventKind, Partial<SecurityEvent>> = {
  'signed-in': { newBrowser: true },
  'password-changed': {},
  'password-reset-asked': {},
  'password-reset': {},
  'password-locked': {},
  'codes-locked': {},
  'two-factor-on': { codesGoTo: 'email' },
  'two-factor-off': {},
  'two-factor-changed': { codesGoTo: 'sms' },
  'provider-linked': { provider: 'Google' },
  'provider-unlinked': { provider: 'accounts.google.com' },
  'email-changed': { emails: { was: 'old@example.com', now: 'new@example.com' } },
  'machine-joined': { machine: 'laptop' },
  'machine-removed': { machine: 'laptop' },
};

describe('what a person is emailed about the security of their account', () => {
  it('mails a sign-in only when it came from a browser the account had not used before', () => {
    expect(mailedTo(event('signed-in'), 'ann@example.com')).toEqual([]);
    expect(mailedTo(event('signed-in', { newBrowser: true }), 'ann@example.com')).toEqual(['ann@example.com']);
  });

  it('mails every other kind, and a change of address to the old address and the new', () => {
    for (const kind of SECURITY_EVENT_KINDS.filter((each) => each !== 'signed-in' && each !== 'email-changed')) {
      expect(mailedTo(event(kind, FULL[kind]), 'ann@example.com'), kind).toEqual(['ann@example.com']);
    }
    expect(mailedTo(event('email-changed', FULL['email-changed']), 'new@example.com')).toEqual(['old@example.com', 'new@example.com']);
  });

  it('writes to nobody where the account has no address', () => {
    expect(mailedTo(event('password-changed'), '')).toEqual([]);
    expect(mailedTo(event('email-changed', { emails: { was: '', now: 'new@example.com' } }), 'new@example.com')).toEqual(['new@example.com']);
  });

  it('says of every kind what happened, when, from which device and address, what to do if it was not them, and that it cannot be turned off', () => {
    for (const kind of SECURITY_EVENT_KINDS) {
      const mail = securityMail(event(kind, FULL[kind]), to());
      expect(mail.text, kind).toContain(eventSaid(event(kind, FULL[kind])));
      expect(mail.text, kind).toContain('When: 29 December 2026 at 14:03 UTC');
      expect(mail.text, kind).toContain('From: Firefox on Linux, at 203.0.113.4');
      expect(mail.text, kind).toContain('If it was not you');
      expect(mail.text, kind).toContain('https://koala.example/#/account');
      expect(mail.text, kind).toContain('cannot be turned off');
      expect(mail.subject.length, kind).toBeGreaterThan(10);
      expect(mail.subject, kind).not.toMatch(/[\r\n]/);
    }
  });

  it('says where a machine someone else added is removed, and nothing of machines when none was added', () => {
    expect(securityMail(event('machine-joined', FULL['machine-joined']), to()).text).toContain('3. Remove the machine on its page under Machines in your Koala.');
    expect(securityMail(event('password-changed'), to()).text).not.toContain('Remove the machine');
  });

  it('says what it does not know instead of leaving it out', () => {
    expect(securityMail({ id: 'e', ownerId: 'ann', kind: 'password-changed', at: '2026-12-29T14:03:20.000Z' }, to()).text).toContain('From: a device and an address Koala could not tell');
    expect(securityMail({ id: 'e', ownerId: 'ann', kind: 'password-changed', at: '2026-12-29T14:03:20.000Z', address: '203.0.113.4' }, to()).text).toContain('From: a device Koala could not tell, at 203.0.113.4');
    expect(securityMail({ id: 'e', ownerId: 'ann', kind: 'password-changed', at: '2026-12-29T14:03:20.000Z', device: 'Firefox on Linux' }, to()).text).toContain('From: Firefox on Linux, at an address Koala could not tell');
  });

  it('says a change the operator made is theirs, not a device\'s', () => {
    const text = securityMail(event('email-changed', { ...FULL['email-changed'], by: 'operator', address: undefined, device: undefined }), to()).text;
    expect(text).toContain('By: whoever runs https://koala.example');
    expect(text).not.toContain('From:');
  });

  it('names what was signed in to: root, their own Koala, someone else\'s, or an app on one', () => {
    const signedIn = (extra: Partial<SecurityEvent>, koalaOwner?: string) => securityMail(event('signed-in', { newBrowser: true, ...extra }), to({ koalaOwner })).text;
    expect(signedIn({})).toContain('Signed in to: your account at https://koala.example');
    expect(signedIn({ koala: { instanceId: 'i1', ownerId: 'ann' } }, 'ann@example.com')).toContain('Signed in to: your own Koala');
    expect(signedIn({ koala: { instanceId: 'i1', ownerId: 'bo' } }, 'bo@example.com')).toContain('Signed in to: bo@example.com\'s Koala');
    expect(signedIn({ koala: { instanceId: 'i1', ownerId: 'bo', app: 'Nextcloud' } }, 'bo@example.com')).toContain('Signed in to: Nextcloud on bo@example.com\'s Koala');
    expect(signedIn({ koala: { instanceId: 'i1', ownerId: 'gone' } })).toContain('Signed in to: a Koala whose owner has no account here any more');
  });

  it('asks for a new password only of an account that has one', () => {
    expect(securityMail(event('signed-in', { newBrowser: true }), to()).text).toContain('change your password');
    const without = securityMail(event('signed-in', { newBrowser: true }), to({ hasPassword: false })).text;
    expect(without).not.toContain('change your password');
    expect(without).toContain('Google, GitHub');
  });

  it('sends the old address of a changed account to whoever runs root, since it can no longer sign in with that address', () => {
    const changed = event('email-changed', FULL['email-changed']);
    expect(securityMail(changed, to({ to: 'old@example.com' })).text).toContain('tell whoever runs https://koala.example at once');
    expect(securityMail(changed, to({ to: 'new@example.com' })).text).not.toContain('at once');
  });

  it('says of a lock how many tries and for how long', () => {
    expect(eventSaid(event('password-locked'))).toBe('Someone tried your Koala password 10 times, so your account is locked to other browsers for 15 minutes. A browser you have signed in on before can still sign in.');
    expect(eventSaid(event('codes-locked'))).toBe('A wrong code was entered for your Koala account 5 times, so no code is accepted for 15 minutes. Koala asks for a code only after your password or another way to sign in was accepted, or in a browser already signed in to your account.');
  });

  it('keeps a machine\'s own name for itself to one line, without anything that is not text', () => {
    expect(onOneLine('laptop\r\nBcc: x@example.com\u0007')).toBe('laptop Bcc: x@example.com');
    const mail = securityMail(event('machine-joined', { machine: 'lap\r\n\r\nWhen: never' }), to());
    expect(mail.text).toContain('"lap When: never"');
  });
});

describe('a sign-in made by the CLI', () => {
  const inABrowser = event('signed-in', { cli: { signIn: 'grant-1' } });
  const withACode = event('signed-in', { cli: { signIn: 'grant-2', code: { askedFrom: '198.51.100.7' } } });

  it('is said to be the CLI\'s, which way it was made, and where the code was asked for', () => {
    expect(eventSaid(inABrowser)).toBe('The Koala CLI was signed in to your Koala account.');
    expect(eventSaid(withACode)).toBe('The Koala CLI was signed in to your Koala account with a code, asked for from 198.51.100.7.');
    expect(eventSaid({ ...withACode, cli: { signIn: 'grant-2', code: {} } })).toBe('The Koala CLI was signed in to your Koala account with a code.');
    expect(eventSaid({ ...inABrowser, newBrowser: true })).toBe('The Koala CLI was signed in to your Koala account. It was allowed from a browser your account had not been used in before.');
  });

  it('is shown as still signed in or ended, without what root knows the sign-in by, and no other event says either', () => {
    const live = new Set(['grant-1']);
    expect(eventView(inABrowser, { ownerId: 'ann', cliSignedIn: live })).toMatchObject({ cli: 'signed-in' });
    expect(eventView(withACode, { ownerId: 'ann', cliSignedIn: live })).toMatchObject({ cli: 'ended' });
    expect(JSON.stringify([eventView(inABrowser, { ownerId: 'ann', cliSignedIn: live }), eventView(withACode, { ownerId: 'ann', cliSignedIn: live })])).not.toContain('grant-');
    expect(eventView(event('signed-in'), { ownerId: 'ann', cliSignedIn: live })).not.toHaveProperty('cli');
  });

  it('is mailed only when allowed from a new browser, as the CLI\'s, with where to sign it out', () => {
    expect(mailedTo(withACode, 'ann@example.com')).toEqual([]);
    const mail = securityMail({ ...withACode, newBrowser: true }, to());
    expect(mail.subject).toBe('The Koala CLI was signed in to your Koala account');
    expect(mail.text).toContain('Signed in to: your account at https://koala.example');
    expect(mail.text).toContain('3. Sign the Koala CLI out under Security at https://koala.example/#/account.');
    expect(securityMail(event('signed-in', { newBrowser: true }), to()).text).not.toContain('CLI');
  });
});

describe('where a person was, as their Koala passes it on to root', () => {
  it('keeps the address and the device it was given, shortened, and nothing else', () => {
    expect(signedFromGiven({ from: { address: '203.0.113.4', device: 'd'.repeat(500), password: 'p' } })).toEqual({ address: '203.0.113.4', device: 'd'.repeat(120) });
    expect(signedFromGiven({ from: { address: 4, device: '' } })).toEqual({});
    expect(signedFromGiven({ from: { address: 'not an address' } })).toEqual({});
    for (const body of [undefined, null, 'x', {}, { from: null }]) expect(signedFromGiven(body)).toEqual({});
  });
});

describe('a change of two-factor sign-in', () => {
  it('is turned on, turned off, or codes going elsewhere, and nothing when the person saved what was there', () => {
    const off = { twoFactorEnabled: false };
    const byEmail = { twoFactorEnabled: true };
    const bySms = { twoFactorEnabled: true, twoFactorPreferredMethod: 'sms' as const, twoFactorPhone: '+15550100' };
    expect(twoFactorChanged(off, off)).toBeUndefined();
    expect(twoFactorChanged(off, byEmail)).toEqual({ kind: 'two-factor-on', codesGoTo: 'email' });
    expect(twoFactorChanged(bySms, off)).toEqual({ kind: 'two-factor-off' });
    expect(twoFactorChanged(byEmail, bySms)).toEqual({ kind: 'two-factor-changed', codesGoTo: 'sms' });
    expect(twoFactorChanged(bySms, { ...bySms, twoFactorPhone: '+15550199' })).toEqual({ kind: 'two-factor-changed', codesGoTo: 'sms' });
    expect(twoFactorChanged(byEmail, { ...byEmail, twoFactorPreferredMethod: 'email', twoFactorPhone: '+15550199' })).toBeUndefined();
  });
});

describe('the record of what happened to an account', () => {
  it('is kept a year unless said otherwise', () => {
    expect(SECURITY_EVENTS_KEPT_DAYS).toBe(365);
    expect(keptUntil('2026-12-29T00:00:00.000Z')).toEqual(new Date('2027-12-29T00:00:00.000Z'));
    expect(keptUntil('2026-12-29T00:00:00.000Z', 1)).toEqual(new Date('2026-12-30T00:00:00.000Z'));
  });

  it('is shown with what happened, when, from where and on which Koala, and nothing that names a browser\'s cookie', () => {
    expect(eventView(event('signed-in', { newBrowser: true, koala: { instanceId: 'i1', ownerId: 'bo' } }), { ownerId: 'ann', koalaOwner: 'bo@example.com', cliSignedIn: new Set() })).toEqual({
      id: 'e1', kind: 'signed-in', at: '2026-12-29T14:03:20.000Z', address: '203.0.113.4', device: 'Firefox on Linux',
      said: 'Your Koala account was signed in to from a browser it had not been used in before.', place: 'bo@example.com\'s Koala',
    });
    expect(eventView(event('password-changed'), { ownerId: 'ann', cliSignedIn: new Set() })).toEqual({ id: 'e1', kind: 'password-changed', at: '2026-12-29T14:03:20.000Z', address: '203.0.113.4', device: 'Firefox on Linux', said: 'Your Koala password was changed.' });
    expect(eventView(event('email-changed', { ...FULL['email-changed'], by: 'operator' }), { ownerId: 'ann', cliSignedIn: new Set() })).toMatchObject({ by: 'operator' });
  });
});
