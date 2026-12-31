import { randomUUID } from 'node:crypto';
import { generateOTP, hashPassword, type AccessRevocations, type Database, type KeptSession, type SecretKey, type UserMetadata } from '../../platform/index.js';
import { codeHash, sameCode } from '../lib/codes.js';
import { passwordProblem, type BreachedPasswords } from '../lib/passwords.js';
import { RESET_WRONG_CODES, resetCodeMail, resetExpiry, resetLive } from '../lib/password-reset.js';
import { emailProblem, normalEmail } from '../lib/sign-up.js';
import type { SignedFrom } from '../lib/security-events.js';
import type { AuthService, SignedInDevice } from './AuthService.js';
import type { SecurityRecorder } from './SecurityEvents.js';
import type { SecurityHappening } from './SecurityHappenings.js';

export type Answered<T> = ({ ok: true } & T) | { ok: false; status: number; error: string };

const RESET_GONE = 'This password reset has ended; ask for a new one';

const withPassword = async (user: UserMetadata, password: string): Promise<UserMetadata> => ({ ...user, passwordHash: await hashPassword(password) });

export class PasswordService {
  constructor(private readonly deps: {
    db: Pick<Database, 'accounts'>;
    codeKey: SecretKey;
    auth: Pick<AuthService, 'codeDelivery' | 'mailInBackground' | 'passwordChangeProblem' | 'forgetPasswordFailures'>;
    breached: BreachedPasswords;
    security: SecurityRecorder;
    happenings: SecurityHappening;
    revocations?: Pick<AccessRevocations, 'revoked'> | undefined;
    now?: (() => Date) | undefined;
  }) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  newPasswordProblem(password: unknown, email?: string): string | undefined {
    return passwordProblem(password, this.deps.breached, email);
  }

  private deliver(email: string, ownerId: string | undefined, code: string, from: SignedFrom | undefined, asked: 'first' | 'again'): Answered<{ devCode?: string | undefined }> {
    const delivery = this.deps.auth.codeDelivery();
    if (delivery.kind === 'refused') return { ok: false, status: 503, error: delivery.why };
    if (!ownerId) return { ok: true };
    const sending = delivery.kind === 'shown' ? Promise.resolve({ ok: true }) : this.deps.auth.mailInBackground(email, resetCodeMail(code, { at: this.now().toISOString(), ...from }));
    if (asked === 'first') void sending.then(({ ok: alreadyMailed }) => this.deps.happenings.happened({ ownerId, kind: 'password-reset-asked', ...from }, { alreadyMailed }));
    return { ok: true, ...(delivery.kind === 'shown' ? { devCode: code } : {}) };
  }

  async forgot(given: unknown, from?: SignedFrom): Promise<Answered<{ reset: string; devCode?: string | undefined }>> {
    const email = normalEmail(given);
    const malformed = emailProblem(email);
    if (malformed) return { ok: false, status: 400, error: malformed };
    const delivery = this.deps.auth.codeDelivery();
    if (delivery.kind === 'refused') return { ok: false, status: 503, error: delivery.why };
    const user = await this.deps.db.accounts.getUserByEmail(email);
    const ownerId = user && !user.removal ? user.id : undefined;
    const id = randomUUID();
    const code = generateOTP();
    await this.deps.db.accounts.savePasswordReset({
      id,
      ...(ownerId ? { ownerId } : {}),
      email,
      codeHash: codeHash(this.deps.codeKey, id, ownerId ? code : randomUUID()),
      wrong: 0,
      sent: 1,
      expiresAt: resetExpiry(this.now()),
    });
    const sent = this.deliver(email, ownerId, code, from, 'first');
    return sent.ok ? { ...sent, reset: id } : sent;
  }

  async resend(id: unknown, from?: SignedFrom): Promise<Answered<{ reset: string; devCode?: string | undefined }>> {
    const reset = typeof id === 'string' && id ? await this.deps.db.accounts.getPasswordReset(id) : undefined;
    if (!resetLive(reset, this.now())) return { ok: false, status: 410, error: RESET_GONE };
    const code = generateOTP();
    if (!await this.deps.db.accounts.newResetCode(reset.id, codeHash(this.deps.codeKey, reset.id, reset.ownerId ? code : randomUUID()), resetExpiry(this.now()))) {
      return { ok: false, status: 429, error: 'We have sent this reset enough codes; ask for a new one' };
    }
    const sent = this.deliver(reset.email, reset.ownerId, code, from, 'again');
    return sent.ok ? { ...sent, reset: reset.id } : sent;
  }

  async reset(input: { id: unknown; code: unknown; password: unknown }, from?: SignedFrom): Promise<Answered<{ email: string }>> {
    if (typeof input.code !== 'string' || !/^\s*\d{6}\s*$/.test(input.code)) return { ok: false, status: 400, error: 'Enter the six digits from the email' };
    const reset = typeof input.id === 'string' && input.id ? await this.deps.db.accounts.getPasswordReset(input.id) : undefined;
    if (!resetLive(reset, this.now())) return { ok: false, status: 410, error: RESET_GONE };
    const weak = this.newPasswordProblem(input.password, reset.email);
    if (weak) return { ok: false, status: 400, error: weak };
    if (!sameCode(this.deps.codeKey, reset, input.code) || !reset.ownerId) {
      const wrong = await this.deps.db.accounts.wrongResetCode(reset.id);
      if (wrong >= RESET_WRONG_CODES) {
        await this.deps.db.accounts.deletePasswordReset(reset.id);
        return { ok: false, status: 410, error: 'That code was wrong too many times; ask for a new reset' };
      }
      return { ok: false, status: 401, error: 'That code is not the one we sent; check the email and try again' };
    }
    const user = await this.deps.db.accounts.getUserById(reset.ownerId);
    if (!user || user.removal) return { ok: false, status: 410, error: RESET_GONE };
    const changed = await withPassword(user, input.password as string);
    await this.deps.auth.forgetPasswordFailures(user.email);
    const done = await this.deps.security.record({ ownerId: user.id, kind: 'password-reset', ...from }, async (tx) => {
      if (!await this.deps.db.accounts.deletePasswordReset(reset.id, tx)) return false;
      await this.deps.db.accounts.saveUser(changed, tx);
    });
    if (!done) return { ok: false, status: 410, error: RESET_GONE };
    await this.endSessions(user.id);
    return { ok: true, email: user.email };
  }

  async change(signedIn: UserMetadata, input: { password: unknown; current: unknown; code: unknown }, device: SignedInDevice, kept: KeptSession, from?: SignedFrom | undefined): Promise<Answered<{ user: UserMetadata }>> {
    const user = await this.deps.db.accounts.getUserById(signedIn.id);
    if (!user || user.removal) return { ok: false, status: 401, error: 'Sign in first' };
    const weak = this.newPasswordProblem(input.password, user.email);
    if (weak) return { ok: false, status: 400, error: weak };
    const refused = await this.deps.auth.passwordChangeProblem(user, {
      ...(typeof input.current === 'string' && input.current ? { current: input.current } : {}),
      ...(typeof input.code === 'string' && input.code.trim() ? { code: input.code.trim() } : {}),
    }, device, from);
    if (refused) return { ok: false, ...refused };
    const changed = await withPassword(user, input.password as string);
    await this.deps.security.record({ ownerId: user.id, kind: 'password-changed', ...from }, (tx) => this.deps.db.accounts.saveUser(changed, tx));
    await this.endSessions(user.id, kept);
    return { ok: true, user: changed };
  }

  private async endSessions(personId: string, kept?: KeptSession): Promise<void> {
    await this.deps.revocations?.revoked({ personId, because: 'password-or-2fa', at: this.now().toISOString(), ...(kept ? { kept } : {}) });
  }
}
