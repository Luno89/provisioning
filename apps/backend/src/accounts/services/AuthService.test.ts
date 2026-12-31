import { describe, expect, it, vi } from 'vitest';
import { failureOf } from '@koala/engine-core/failures';
import { hashPassword } from '../../platform/lib/auth.js';
import type { UserMetadata } from '../../platform/lib/types.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { heardSecurity } from '../testing/security.js';
import { AuthService as KeyedAuthService, type CodeMail } from './AuthService.js';
import { SecurityEvents } from './SecurityEvents.js';

const CODE_KEY = 'the-data-key-codes-are-kept-with';
const FROM = { address: '198.51.100.4', device: 'Firefox on Linux' };

class AuthService extends KeyedAuthService {
  constructor(db: ReturnType<typeof memoryDatabase>, options: Partial<ConstructorParameters<typeof KeyedAuthService>[1]> = {}) {
    super(db, { codeKey: CODE_KEY, security: undefined, happenings: undefined, ...options });
  }
}

type TwilioRequest = { url: string; init: RequestInit };

function twilioAnswers(status: number, body: string, headers: Record<string, string> = {}): { requests: TwilioRequest[]; fetch: typeof fetch } {
  const requests: TwilioRequest[] = [];
  const answer = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), init: init ?? {} });
    return new Response(body, { status, headers });
  }) as typeof fetch;
  return { requests, fetch: answer };
}

const codeMail = () => {
  const sent: string[] = [];
  const mail = { available: () => ({ ok: true as const }), toAddress: vi.fn(async (_to: string, message: { text: string }) => { sent.push(/\b(\d{6})\b/.exec(message.text)![1]!); }) };
  return { sent, mail };
};

const someone = (id: string, extra: Partial<UserMetadata> = {}): UserMetadata => ({ id, email: `${id}@example.com`, twoFactorEnabled: true, twoFactorPreferredMethod: 'email', emailVerified: true, createdAt: '', ...extra });

const unavailable = (why: string): CodeMail => ({ available: () => ({ ok: false as const, why }), toAddress: vi.fn() });

describe('AuthService', () => {
  it('emails a sign-in code that works once, and is kept only as a hash', async () => {
    const db = memoryDatabase();
    const { sent, mail } = codeMail();
    const authService = new AuthService(db, { mail });
    expect(await authService.sendCode(someone('user-1'), 'sign-in')).toEqual({ kind: 'sent' });
    const held = await db.accounts.getTwoFactorCode('sign-in:user-1');
    expect(JSON.stringify(held)).not.toContain(sent[0]);
    expect(await authService.checkCode('user-1', 'sign-in', sent[0]!)).toEqual({ kind: 'ok' });
    expect(await authService.checkCode('user-1', 'sign-in', sent[0]!)).toEqual({ kind: 'wrong' });
  });

  it('keeps a confirmation code apart from a sign-in code', async () => {
    const { sent, mail } = codeMail();
    const authService = new AuthService(memoryDatabase(), { mail });
    await authService.sendCode(someone('user-2'), 'confirm');
    expect(await authService.checkCode('user-2', 'sign-in', sent[0]!)).toEqual({ kind: 'wrong' });
    expect(await authService.checkCode('user-2', 'confirm', sent[0]!)).toEqual({ kind: 'ok' });
  });

  it('refuses a code once it has expired', async () => {
    const { sent, mail } = codeMail();
    let clock = Date.now();
    const authService = new AuthService(memoryDatabase(), { mail, now: () => clock });
    await authService.sendCode(someone('user-3'), 'sign-in');
    clock += 10 * 60 * 1000;
    expect(await authService.checkCode('user-3', 'sign-in', sent[0]!)).toEqual({ kind: 'wrong' });
  });

  it('counts wrong codes per account across sign-ins, so a fresh sign-in does not start the count again, and locks codes for fifteen minutes', async () => {
    const { sent, mail } = codeMail();
    let clock = Date.now();
    const authService = new AuthService(memoryDatabase(), { mail, now: () => clock });
    const user = someone('user-6');
    const wrongFor = (code: string) => (code === '000000' ? '111111' : '000000');
    for (let signIn = 0; signIn < 2; signIn += 1) {
      await authService.sendCode(user, 'sign-in');
      const code = sent[sent.length - 1]!;
      expect(await authService.checkCode(user.id, 'sign-in', wrongFor(code))).toEqual({ kind: 'wrong' });
      expect(await authService.checkCode(user.id, 'sign-in', wrongFor(code))).toEqual({ kind: 'wrong' });
    }
    await authService.sendCode(user, 'confirm');
    const last = sent[sent.length - 1]!;
    expect(await authService.checkCode(user.id, 'confirm', wrongFor(last))).toMatchObject({ kind: 'locked' });
    const lockedOut = await authService.checkCode(user.id, 'confirm', last);
    expect(lockedOut.kind).toBe('locked');
    expect(lockedOut.kind === 'locked' ? lockedOut.said : '').toContain('15 minutes');
    expect(await authService.sendCode(user, 'sign-in')).toMatchObject({ kind: 'locked' });
    expect(await authService.codesLockedSaid(user.id)).toContain('15 minutes');
    expect(mail.toAddress).toHaveBeenCalledTimes(3);
    clock += 16 * 60 * 1000;
    expect(await authService.codesLockedSaid(user.id)).toBeUndefined();
    await authService.sendCode(user, 'sign-in');
    expect(await authService.checkCode(user.id, 'sign-in', sent[sent.length - 1]!)).toEqual({ kind: 'ok' });
  });

  describe('passwords', () => {
    const telling = () => {
      const { happened, happenings } = heardSecurity();
      const pushed: Array<{ ownerId: string; title: string; body: string; tag?: string | undefined }> = [];
      let toldByPush!: () => void;
      const pushedOnce = new Promise<void>((done) => { toldByPush = done; });
      const authService = new AuthService(memoryDatabase(), {
        happenings,
        push: { toPerson: async (ownerId, message) => { pushed.push({ ownerId, ...message }); toldByPush(); return 1; } },
      });
      return { authService, happened, pushed, pushedOnce };
    };

    it('locks an account after ten wrong passwords from strangers, tells its person once by email and push, and keeps the locked browser\'s own count apart', async () => {
      const { authService, happened, pushed, pushedOnce } = telling();
      const user = someone('user-7', { twoFactorEnabled: false, passwordHash: await hashPassword('the-real-password-1') });
      const answers: string[] = [];
      for (let n = 0; n < 11; n += 1) answers.push((await authService.checkPassword(user.email, user, 'not-the-password-1', undefined, FROM)).kind);
      expect(answers.slice(0, 10)).toEqual(Array(10).fill('wrong'));
      expect(answers[10]).toBe('locked');
      await pushedOnce;
      expect(happened).toEqual([{ ownerId: 'user-7', kind: 'password-locked', ...FROM }]);
      expect(pushed).toEqual([expect.objectContaining({ ownerId: 'user-7', title: 'Your account is locked to other browsers' })]);
      expect(pushed[0]!.body).toContain('10 times from 198.51.100.4');
      expect(await authService.checkPassword(user.email, user, 'the-real-password-1', { account: user.email, id: 'own-browser' })).toEqual({ kind: 'ok' });
      for (let n = 0; n < 10; n += 1) await authService.checkPassword(user.email, user, 'not-the-password-1', { account: user.email, id: 'own-browser' });
      expect(happened).toHaveLength(1);
      expect(pushed).toHaveLength(1);
    });

    it('tells the account\'s person once, by email and push, when wrong codes lock its codes', async () => {
      const { authService, happened, pushed, pushedOnce } = telling();
      for (let n = 0; n < 4; n += 1) expect((await authService.checkCode('user-17', 'sign-in', '000000', FROM)).kind).toBe('wrong');
      expect(happened).toEqual([]);
      for (let n = 0; n < 3; n += 1) expect((await authService.checkCode('user-17', 'sign-in', '000000', FROM)).kind).toBe('locked');
      await pushedOnce;
      expect(happened).toEqual([{ ownerId: 'user-17', kind: 'codes-locked', ...FROM }]);
      expect(pushed).toEqual([expect.objectContaining({ ownerId: 'user-17', tag: 'codes-locked' })]);
    });

    it('counts a wrong code asked for before a risky change with the browser it came from', async () => {
      const { happened, happenings } = heardSecurity();
      const authService = new AuthService(memoryDatabase(), { happenings });
      const user = someone('user-18');
      for (let n = 0; n < 5; n += 1) await authService.confirmProblem(user, { code: '000000' }, undefined, FROM);
      expect(happened).toEqual([{ ownerId: 'user-18', kind: 'codes-locked', ...FROM }]);
      const changing = someone('user-19');
      for (let n = 0; n < 5; n += 1) await authService.passwordChangeProblem(changing, { code: '000000' }, undefined, FROM);
      expect(happened.at(-1)).toEqual({ ownerId: 'user-19', kind: 'codes-locked', ...FROM });
    });

    it('answers a sign-in for an account that does not exist as it answers a wrong password', async () => {
      const authService = new AuthService(memoryDatabase());
      expect(await authService.checkPassword('nobody@example.com', undefined, 'some-long-password', undefined)).toEqual({ kind: 'wrong' });
    });

    it('forgets an account\'s wrong passwords when asked, so a reset starts it afresh', async () => {
      const authService = new AuthService(memoryDatabase());
      const user = someone('user-13', { twoFactorEnabled: false, passwordHash: await hashPassword('the-real-password-1') });
      for (let n = 0; n < 10; n += 1) await authService.checkPassword(user.email, user, 'not-the-password-1', undefined);
      expect((await authService.checkPassword(user.email, user, 'the-real-password-1', undefined)).kind).toBe('locked');
      await authService.forgetPasswordFailures(user.email);
      expect(await authService.checkPassword(user.email, user, 'the-real-password-1', undefined)).toEqual({ kind: 'ok' });
    });

    it('writes a lock down for its email even when the push about it fails', async () => {
      const { happened, happenings } = heardSecurity();
      const toPerson = vi.fn(async () => { throw new Error('no subscription'); });
      const authService = new AuthService(memoryDatabase(), { happenings, push: { toPerson } });
      const warn = vi.spyOn(authService['logger'], 'warn');
      await authService.tellLocked('user-14', 'password-locked', undefined);
      expect(happened).toEqual([{ ownerId: 'user-14', kind: 'password-locked' }]);
      expect(toPerson).toHaveBeenCalledWith('user-14', expect.objectContaining({ tag: 'account-locked', body: expect.stringContaining('from an address we could not tell') as string }));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('was not told by push'));
    });

    it('writes a lock down where the server sends no email, so the email waits instead of being lost', async () => {
      const mail = unavailable('no mail here');
      const { happened, happenings } = heardSecurity();
      const authService = new AuthService(memoryDatabase(), { mail, happenings });
      await authService.tellLocked('user-15', 'password-locked', FROM);
      expect(mail.toAddress).not.toHaveBeenCalled();
      expect(happened).toEqual([{ ownerId: 'user-15', kind: 'password-locked', ...FROM }]);
    });
  });

  describe('proving it is the person before a risky change', () => {
    it('asks a code with two-factor on, the password with it off, and an emailed code from an account with no password', async () => {
      const { sent, mail } = codeMail();
      const authService = new AuthService(memoryDatabase(), { mail });
      const withTwoFactor = someone('user-8', { passwordHash: await hashPassword('the-real-password-1') });
      expect(await authService.confirmProblem(withTwoFactor, { password: 'the-real-password-1' }, undefined)).toEqual({ status: 403, error: 'Enter a current code from your two-factor sign-in to do this' });
      await authService.sendCode(withTwoFactor, 'confirm');
      expect(await authService.confirmProblem(withTwoFactor, { code: sent[0]! }, undefined)).toBeUndefined();
      const withPassword = someone('user-9', { twoFactorEnabled: false, passwordHash: await hashPassword('the-real-password-1') });
      expect(await authService.confirmProblem(withPassword, {}, undefined)).toEqual({ status: 403, error: 'Enter your password to do this' });
      expect(await authService.confirmProblem(withPassword, { password: 'not-it-at-all-1' }, undefined)).toEqual({ status: 403, error: 'That is not your password' });
      expect(await authService.confirmProblem(withPassword, { password: 'the-real-password-1' }, undefined)).toBeUndefined();
      const noPassword = someone('user-10', { twoFactorEnabled: false });
      expect(await authService.confirmProblem(noPassword, { password: 'anything-at-all-1' }, undefined)).toEqual({ status: 403, error: 'Enter the code we email you to do this' });
      await authService.sendCode(noPassword, 'confirm');
      expect(mail.toAddress).toHaveBeenLastCalledWith('user-10@example.com', expect.objectContaining({ subject: 'Your Koala confirmation code' }));
      expect(await authService.confirmProblem(noPassword, { code: sent[sent.length - 1]! }, undefined)).toBeUndefined();
    });

    it('refuses a wrong code, saying to ask for a new one, and answers 429 once the password is locked', async () => {
      const { mail } = codeMail();
      const authService = new AuthService(memoryDatabase(), { mail });
      const withTwoFactor = someone('user-16', { passwordHash: await hashPassword('the-real-password-1') });
      await authService.sendCode(withTwoFactor, 'confirm');
      expect(await authService.confirmProblem(withTwoFactor, { code: '000000' }, undefined)).toEqual({ status: 403, error: 'That code is not the one we sent, or it has expired; ask for a new one' });
      const withPassword = someone('user-17', { twoFactorEnabled: false, passwordHash: await hashPassword('the-real-password-1') });
      const quiet = new AuthService(memoryDatabase());
      for (let n = 0; n < 10; n += 1) await quiet.confirmProblem(withPassword, { password: 'not-it-at-all-1' }, undefined);
      expect(await quiet.confirmProblem(withPassword, { password: 'the-real-password-1' }, undefined)).toMatchObject({ status: 429 });
    });

    it('takes a fresh sign-in through root once, for five minutes, as the proof where accounts are not held', async () => {
      let clock = Date.parse('2026-12-12T10:00:00.000Z');
      const db = memoryDatabase();
      const authService = new AuthService(db, { now: () => clock });
      const person = someone('user-30', { twoFactorEnabled: false });
      const asked = { status: 403, error: 'Sign in again through root to do this; that sign-in counts once, for five minutes' };
      expect(await authService.rootSignInProblem(person, undefined)).toEqual(asked);
      const fresh = await authService.rootSignInProof(person.id);
      expect(fresh.until).toBe(clock + 5 * 60_000);
      expect(JSON.stringify(await db.accounts.getTwoFactorCode('confirm:user-30'))).not.toContain(fresh.proof);
      expect(await authService.rootSignInProblem(someone('user-31', { twoFactorEnabled: false }), fresh.proof)).toEqual(asked);
      expect(await authService.rootSignInProblem(person, fresh.proof)).toBeUndefined();
      expect(await authService.rootSignInProblem(person, fresh.proof)).toEqual(asked);
      const stale = await authService.rootSignInProof(person.id);
      clock += 5 * 60_000;
      expect(await authService.rootSignInProblem(person, stale.proof)).toEqual(asked);
      const superseded = await authService.rootSignInProof(person.id);
      const latest = await authService.rootSignInProof(person.id);
      expect(await authService.rootSignInProblem(person, superseded.proof)).toEqual(asked);
      expect(await authService.rootSignInProblem(person, latest.proof)).toBeUndefined();
    });

    it('answers 429 when a code is tried while codes are locked', async () => {
      const { mail } = codeMail();
      const authService = new AuthService(memoryDatabase(), { mail });
      const user = someone('user-18', { passwordHash: await hashPassword('the-real-password-1') });
      for (let n = 0; n < 5; n += 1) await authService.checkCode(user.id, 'confirm', '000000');
      expect(await authService.confirmProblem(user, { code: '123456' }, undefined)).toMatchObject({ status: 429 });
    });

    it('asks the current password to change it, and a code as well with two-factor on', async () => {
      const { sent, mail } = codeMail();
      const authService = new AuthService(memoryDatabase(), { mail });
      const user = someone('user-11', { passwordHash: await hashPassword('the-real-password-1') });
      expect(await authService.passwordChangeProblem(user, {}, undefined)).toEqual({ status: 403, error: 'Enter your current password to change it' });
      expect(await authService.passwordChangeProblem(user, { current: 'wrong-password-12' }, undefined)).toEqual({ status: 403, error: 'That is not your current password' });
      expect((await authService.passwordChangeProblem(user, { current: 'the-real-password-1' }, undefined))?.error).toContain('two-factor');
      await authService.sendCode(user, 'confirm');
      expect(await authService.passwordChangeProblem(user, { current: 'the-real-password-1', code: sent[0]! }, undefined)).toBeUndefined();
    });

    it('asks only the current password to change one when two-factor is off', async () => {
      const authService = new AuthService(memoryDatabase());
      const user = someone('user-19', { twoFactorEnabled: false, passwordHash: await hashPassword('the-real-password-1') });
      expect(await authService.passwordChangeProblem(user, { current: 'the-real-password-1' }, undefined)).toBeUndefined();
    });
  });

  describe('sending sign-in codes', () => {
    const person = someone('user-5', { email: 'five@example.com' });

    it('logs the code for the developer when the server sends no email', async () => {
      const authService = new AuthService(memoryDatabase());
      const spy = vi.spyOn(authService['logger'], 'warn');
      await authService.send2FACode(someone('user-4', { email: 'test@example.com' }), '999999');
      expect(spy).toHaveBeenCalledWith(expect.stringContaining('[DEVELOPER 2FA ALERT]'));
      expect(spy).toHaveBeenCalledWith(expect.stringContaining('test@example.com'));
      expect(spy).toHaveBeenCalledWith(expect.stringContaining('999999'));
    });

    it('emails the code where the server sends email, and logs nothing of it', async () => {
      const toAddress = vi.fn(async (_to: string, _message: { subject: string; text: string }) => undefined);
      const authService = new AuthService(memoryDatabase(), { mail: { available: () => ({ ok: true as const }), toAddress }, production: true });
      const warn = vi.spyOn(authService['logger'], 'warn');
      await authService.send2FACode(person, '424242');
      expect(toAddress.mock.calls.map(([to]) => to)).toEqual(['five@example.com']);
      expect(toAddress.mock.calls[0]?.[1].text).toContain('424242');
      expect(warn).not.toHaveBeenCalled();
    });

    it('never logs a code in production, and will not switch on a way it cannot send', async () => {
      const authService = new AuthService(memoryDatabase(), { mail: unavailable('MAIL_SMTP_URL is not set'), production: true });
      const warn = vi.spyOn(authService['logger'], 'warn');
      await expect(authService.send2FACode(person, '424242')).rejects.toThrow('a sign-in code cannot be sent by email to five@example.com, since MAIL_SMTP_URL is not set');
      expect(warn).not.toHaveBeenCalled();
      expect(authService.sendingProblem('email')).toBe('sign-in codes by email need this server to send email, and MAIL_SMTP_URL is not set');
      expect(authService.sendingProblem('sms')).toContain('need Twilio');
      expect(new AuthService(memoryDatabase()).sendingProblem('email')).toBeUndefined();
    });

    it('says a server with no mail at all sends none', () => {
      expect(new AuthService(memoryDatabase(), { production: true }).sendingProblem('email')).toBe('sign-in codes by email need this server to send email, and it sends none');
    });

    describe('by SMS', () => {
      const texted = someone('user-20', { twoFactorPreferredMethod: 'sms', twoFactorPhone: '+15550100' });

      const twilio = { accountSid: 'AC123', authToken: 'token', phoneNumber: '+15550199' };
      const textedWith = (answered: { fetch: typeof fetch }) => new AuthService(memoryDatabase(), { twilio, fetch: answered.fetch });

      it('sends the code through Twilio, signed in as the account', async () => {
        const answered = twilioAnswers(201, '{}');
        await textedWith(answered).send2FACode(texted, '123456');
        expect(answered.requests).toHaveLength(1);
        expect(answered.requests[0]?.url).toBe('https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json');
        expect(answered.requests[0]?.init.method).toBe('POST');
        expect((answered.requests[0]?.init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from('AC123:token').toString('base64')}`);
        const sent = new URLSearchParams(String(answered.requests[0]?.init.body));
        expect(sent.get('To')).toBe('+15550100');
        expect(sent.get('From')).toBe('+15550199');
        expect(sent.get('Body')).toBe('Your Koala sign-in code is: 123456');
      });

      it('words a confirmation code as one', async () => {
        const answered = twilioAnswers(201, '{}');
        await textedWith(answered).send2FACode(texted, '654321', 'confirm');
        expect(new URLSearchParams(String(answered.requests[0]?.init.body)).get('Body')).toBe('Your Koala confirmation code is: 654321');
      });

      it('fails for good with what Twilio said when it refuses', async () => {
        const failed = await textedWith(twilioAnswers(401, 'bad credentials')).send2FACode(texted, '123456').then(() => undefined, (err: unknown) => err);
        expect((failed as Error).message).toBe('Twilio API responded with status 401: bad credentials');
        expect(failureOf(failed)).toEqual({ kind: 'final', reason: 'it refused the request (401)' });
      });

      it('fails as temporary when Twilio is busy, carrying when to ask again', async () => {
        const failed = await textedWith(twilioAnswers(503, 'down', { 'retry-after': '20' })).send2FACode(texted, '123456').then(() => undefined, (err: unknown) => err);
        expect(failureOf(failed)).toEqual({ kind: 'temporary', reason: 'it answered 503, asking to be asked again after 20' });
      });

      it('fails with the connection\'s own failure, which the one rule judges', async () => {
        const refused = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
        const failed = await new AuthService(memoryDatabase(), { twilio, fetch: (async () => { throw refused; }) as typeof fetch }).send2FACode(texted, '123456').then(() => undefined, (err: unknown) => err);
        expect(failed).toBe(refused);
        expect(failureOf(failed).kind).toBe('temporary');
      });

      it('shows the code to the developer when Twilio is not set up, and refuses in production', async () => {
        const authService = new AuthService(memoryDatabase());
        const warn = vi.spyOn(authService['logger'], 'warn');
        await authService.send2FACode(texted, '123456');
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('by SMS to +15550100'));
        await expect(new AuthService(memoryDatabase(), { production: true }).send2FACode(texted, '123456')).rejects.toThrow('a sign-in code cannot be sent by SMS to +15550100, since Twilio is not set up');
      });

      it('fails when the account has no phone number', async () => {
        await expect(new AuthService(memoryDatabase()).send2FACode(someone('user-21', { twoFactorPreferredMethod: 'sms' }), '123456')).rejects.toThrow('no phone number');
      });

      it('says in production whether Twilio is set up for SMS', () => {
        const authService = new AuthService(memoryDatabase(), { production: true });
        expect(authService.sendingProblem('sms')).toBe('sign-in codes by SMS need Twilio, which this server does not have set up');
        expect(new AuthService(memoryDatabase(), { production: true, twilio }).sendingProblem('sms')).toBeUndefined();
        expect(new AuthService(memoryDatabase()).sendingProblem('sms')).toBeUndefined();
      });
    });
  });

  describe('sign-up codes', () => {
    it('emails a sign-up code where the server sends email, and logs nothing of it', async () => {
      const toAddress = vi.fn(async (_to: string, _message: { subject: string; text: string }) => undefined);
      const authService = new AuthService(memoryDatabase(), { mail: { available: () => ({ ok: true as const }), toAddress }, production: true });
      const warn = vi.spyOn(authService['logger'], 'warn');
      expect(await authService.sendSignUpCode('new@example.com', '135790')).toEqual({ kind: 'sent' });
      expect(toAddress.mock.calls.map(([to, message]) => [to, message.subject])).toEqual([['new@example.com', 'Your Koala sign-up code']]);
      expect(toAddress.mock.calls[0]?.[1].text).toContain('135790');
      expect(warn).not.toHaveBeenCalled();
    });

    it('refuses a sign-up in production when no email can be sent, never logging or handing back its code', async () => {
      const authService = new AuthService(memoryDatabase(), { mail: unavailable('MAIL_SMTP_URL is not set'), production: true });
      const warn = vi.spyOn(authService['logger'], 'warn');
      const answer = await authService.sendSignUpCode('new@example.com', '135790');
      expect(answer).toEqual({ kind: 'refused', why: 'This server cannot send email yet (MAIL_SMTP_URL is not set), so it cannot confirm your address; ask whoever runs it' });
      expect(JSON.stringify(answer)).not.toContain('135790');
      expect(warn).not.toHaveBeenCalled();
    });

    it('shows a sign-up code to the developer outside production when no email can be sent', async () => {
      const authService = new AuthService(memoryDatabase());
      const warn = vi.spyOn(authService['logger'], 'warn');
      expect(await authService.sendSignUpCode('new@example.com', '135790')).toEqual({ kind: 'shown', code: '135790' });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('new@example.com'));
    });

    it('says how a code would reach a person', () => {
      expect(new AuthService(memoryDatabase()).codeDelivery()).toEqual({ kind: 'shown' });
      expect(new AuthService(memoryDatabase(), { production: true }).codeDelivery()).toEqual({ kind: 'refused', why: 'This server cannot send email yet (it sends none), so it cannot send you a code; ask whoever runs it' });
      const refused = new AuthService(memoryDatabase(), { mail: unavailable('no relay'), production: true }).codeDelivery();
      expect(refused.kind === 'refused' ? refused.why : '').toContain('no relay');
      expect(new AuthService(memoryDatabase(), { mail: codeMail().mail, production: true }).codeDelivery()).toEqual({ kind: 'mail' });
    });

    it('mails in the background, saying so in the log when it does not arrive', async () => {
      const authService = new AuthService(memoryDatabase(), { mail: { available: () => ({ ok: true as const }), toAddress: async () => { throw new Error('smtp down'); } } });
      const warn = vi.spyOn(authService['logger'], 'warn');
      expect(await authService.mailInBackground('ann@example.com', { subject: 'Hello', text: 'x' })).toEqual({ ok: false, why: 'smtp down' });
      expect(warn).toHaveBeenCalledWith('[AuthService] "Hello" did not reach ann@example.com: smtp down');
      expect(await new AuthService(memoryDatabase()).mailInBackground('ann@example.com', { subject: 'Hello', text: 'x' })).toEqual({ ok: false, why: 'this server was given no way to send email' });
      expect(await new AuthService(memoryDatabase(), { mail: { available: () => ({ ok: true as const }), toAddress: async () => undefined } }).mailInBackground('ann@example.com', { subject: 'Hello', text: 'x' })).toEqual({ ok: true });
    });
  });

  it('sends an account at most five confirmation codes in fifteen minutes, counted in the store', async () => {
    const db = memoryDatabase();
    const { mail } = codeMail();
    const clock = Date.now();
    const authService = new AuthService(db, { mail, now: () => clock });
    const user = someone('user-12');
    for (let n = 0; n < 5; n += 1) expect(await authService.sendConfirmCode(user)).toEqual({ kind: 'sent' });
    const limited = await authService.sendConfirmCode(user);
    expect(limited.kind).toBe('limited');
    expect(limited.kind === 'limited' ? limited.said : '').toContain('5 confirmation codes in the last 15 minutes');
    expect(await new AuthService(db, { mail, now: () => clock + 60_000 }).sendConfirmCode(user)).toMatchObject({ kind: 'limited' });
    expect(mail.toAddress).toHaveBeenCalledTimes(5);
    expect(await new AuthService(db, { mail, now: () => clock + 15 * 60_000 + 1 }).sendConfirmCode(user)).toEqual({ kind: 'sent' });
  });

  it('refuses a confirmation code while the account\'s codes are locked', async () => {
    const authService = new AuthService(memoryDatabase(), { mail: codeMail().mail });
    const user = someone('user-22');
    for (let n = 0; n < 5; n += 1) await authService.checkCode(user.id, 'confirm', '000000');
    expect(await authService.sendConfirmCode(user)).toMatchObject({ kind: 'locked' });
  });

  describe('signing in with a provider', () => {
    const person = { provider: 'Google', issuer: 'https://accounts.google.com', subject: 'sub-1', email: 'new@example.com', verified: true };
    const accept = async () => null;

    it('makes an account for someone new whose invite is accepted, the first of them an operator', async () => {
      const db = memoryDatabase();
      const authService = new AuthService(db);
      const consume = vi.fn(accept);
      const first = await authService.signInWithProvider(person, 'invite-1', consume);
      expect(first).toMatchObject({ kind: 'signed-in', user: { email: 'new@example.com', roles: ['operator'], emailVerified: true, signInLinks: [{ issuer: person.issuer, subject: 'sub-1' }] } });
      expect(consume).toHaveBeenCalledWith('invite-1', expect.any(String), true, 'new@example.com');
      expect((await db.accounts.getUsers()).map((user) => user.email)).toEqual(['new@example.com']);
      const second = await authService.signInWithProvider({ ...person, subject: 'sub-2', email: 'second@example.com' }, 'invite-2', consume);
      expect(second.kind === 'signed-in' ? second.user.roles : 'refused').toBeUndefined();
      expect(consume).toHaveBeenLastCalledWith('invite-2', expect.any(String), false, 'second@example.com');
    });

    it('makes no account when the invite is refused', async () => {
      const db = memoryDatabase();
      const answer = await new AuthService(db).signInWithProvider(person, undefined, async () => 'You need an invite');
      expect(answer).toEqual({ kind: 'refused', why: 'You need an invite' });
      expect(await db.accounts.getUsers()).toEqual([]);
    });

    it('signs in the account linked to the subject, and refuses what the match refuses', async () => {
      const db = memoryDatabase();
      await db.accounts.saveUser(someone('linked', { email: 'linked@example.com', twoFactorEnabled: false, signInLinks: [{ issuer: person.issuer, subject: 'sub-1' }] }));
      const authService = new AuthService(db);
      expect(await authService.signInWithProvider(person, undefined, accept)).toMatchObject({ kind: 'signed-in', user: { id: 'linked' } });
      const refused = await authService.signInWithProvider({ ...person, subject: 'sub-9', verified: false }, undefined, accept);
      expect(refused.kind === 'refused' ? refused.why : '').toContain('does not say new@example.com is verified');
    });

    it('joins an existing account by its confirmed address, remembering the link', async () => {
      const db = memoryDatabase();
      await db.accounts.saveUser(someone('ann', { email: 'new@example.com', twoFactorEnabled: false }));
      const { recorded, security } = heardSecurity();
      const authService = new AuthService(db, { security });
      const answer = await authService.signInWithProvider(person, undefined, accept, FROM);
      expect(answer).toMatchObject({ kind: 'signed-in', user: { id: 'ann' } });
      expect((await db.accounts.getUserById('ann'))?.signInLinks).toEqual([{ issuer: person.issuer, subject: 'sub-1' }]);
      expect(recorded).toEqual([{ ownerId: 'ann', kind: 'provider-linked', provider: person.provider, ...FROM }]);
      await authService.signInWithProvider(person, undefined, accept, FROM);
      expect(recorded).toHaveLength(1);
    });

    it('links no provider it could not write down, so the next sign-in links it and tells of it', async () => {
      const db = memoryDatabase();
      await db.accounts.saveUser(someone('ann', { email: 'new@example.com', twoFactorEnabled: false }));
      vi.spyOn(db.accounts, 'addSecurityEvent').mockRejectedValueOnce(new Error('the store refused the write'));
      const authService = new AuthService(db, { security: new SecurityEvents({ db }) });
      await expect(authService.signInWithProvider(person, undefined, accept, FROM)).rejects.toThrow('the store refused the write');
      expect((await db.accounts.getUserById('ann'))?.signInLinks).toBeUndefined();
      expect(await authService.signInWithProvider(person, undefined, accept, FROM)).toMatchObject({ kind: 'signed-in' });
      expect((await db.accounts.securityEventsOf('ann', { limit: 5 })).map((event) => event.kind)).toEqual(['provider-linked']);
    });

    it('says nothing of a link made with the account itself', async () => {
      const { recorded, security } = heardSecurity();
      const authService = new AuthService(memoryDatabase(), { security });
      await authService.signInWithProvider(person, 'invite-1', accept, FROM);
      expect(recorded).toEqual([]);
    });

    it('refuses an account being removed', async () => {
      const db = memoryDatabase();
      await db.accounts.saveUser(someone('gone', { twoFactorEnabled: false, signInLinks: [{ issuer: person.issuer, subject: 'sub-1' }], removal: { startedAt: 't', workflowId: 'w' } as never }));
      expect(await new AuthService(db).signInWithProvider(person, undefined, accept)).toEqual({ kind: 'refused', why: 'This account is being removed' });
    });

    it('asks for the second factor of an account that has one, sending the code', async () => {
      const db = memoryDatabase();
      await db.accounts.saveUser(someone('ann', { email: 'new@example.com', signInLinks: [{ issuer: person.issuer, subject: 'sub-1' }] }));
      const { sent, mail } = codeMail();
      const answer = await new AuthService(db, { mail }).signInWithProvider(person, undefined, accept);
      expect(answer).toMatchObject({ kind: 'second-factor', user: { id: 'ann' } });
      expect(sent).toHaveLength(1);
      expect(mail.toAddress).toHaveBeenCalledWith('new@example.com', expect.objectContaining({ subject: 'Your Koala sign-in code' }));
    });

    it('refuses with why when the account\'s codes are locked', async () => {
      const db = memoryDatabase();
      await db.accounts.saveUser(someone('ann', { email: 'new@example.com', signInLinks: [{ issuer: person.issuer, subject: 'sub-1' }] }));
      const authService = new AuthService(db, { mail: codeMail().mail });
      for (let n = 0; n < 5; n += 1) await authService.checkCode('ann', 'sign-in', '000000');
      const locked = await authService.signInWithProvider(person, undefined, accept);
      expect(locked.kind === 'refused' ? locked.why : '').toContain('15 minutes');
    });
  });
});
