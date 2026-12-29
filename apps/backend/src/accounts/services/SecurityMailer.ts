import { reopening, type MailMessage, type Reopening, type Watching } from '../../platform/index.js';
import { keptUntil, REFUSED_MAILS_KEPT_DAYS, securityMail, type SecurityMail } from '../lib/security-events.js';
import type { AccountsStore } from '../store.js';

export const MAIL_AGAIN_FIRST_MS = 5_000;
export const MAIL_AGAIN_MOST_MS = 15 * 60_000;

export interface UnsentMail {
  id: string;
  to: string;
  subject: string;
  at: string;
  attempts: number;
  lastTriedAt?: string | undefined;
  why: string;
  trying: boolean;
}

const answerOf = (err: unknown): number | undefined => {
  const code = (err as { responseCode?: unknown }).responseCode;
  return typeof code === 'number' ? code : undefined;
};

export class SecurityMailer {
  private sending: Promise<void> | undefined;
  private askedAgain = false;
  private following = false;
  private next: ReturnType<typeof setTimeout> | undefined;
  private readonly again: Reopening;

  constructor(private readonly deps: {
    store: Pick<AccountsStore, 'securityMails' | 'securityMailTried' | 'securityMailSent' | 'watchNewSecurityMails' | 'getUserById'>;
    mail: { toAddress(to: string, message: MailMessage): Promise<void> };
    rootUrl: string;
    log: (line: string) => void;
    now?: (() => Date) | undefined;
    again?: Reopening | undefined;
  }) {
    this.again = deps.again ?? reopening(MAIL_AGAIN_FIRST_MS, MAIL_AGAIN_MOST_MS);
  }

  private now(): string {
    return (this.deps.now?.() ?? new Date()).toISOString();
  }

  start(): Watching {
    this.following = true;
    const watching = this.deps.store.watchNewSecurityMails(() => this.wake());
    void watching.ready.then(() => this.wake());
    return {
      ready: watching.ready,
      close: async () => {
        this.following = false;
        clearTimeout(this.next);
        await watching.close();
      },
    };
  }

  async settled(): Promise<void> {
    while (this.sending) await this.sending;
  }

  private wake(): void {
    if (!this.following) return;
    if (this.sending) {
      this.askedAgain = true;
      return;
    }
    clearTimeout(this.next);
    this.sending = this.round().finally(() => {
      this.sending = undefined;
      if (!this.askedAgain) return;
      this.askedAgain = false;
      this.wake();
    });
  }

  private async round(): Promise<void> {
    let left: boolean;
    try {
      left = await this.deliver();
    } catch (err) {
      this.deps.log(`[security-mail] the emails about people's accounts could not be read or marked: ${(err as Error).message}; trying again in ${this.again.seconds} s`);
      left = true;
    }
    if (!left) {
      this.again.reset();
      return;
    }
    if (!this.following) return;
    this.next = this.again.later(() => this.wake());
    this.next.unref();
  }

  async deliver(): Promise<boolean> {
    let left = false;
    for (const waiting of await this.deps.store.securityMails()) {
      if (waiting.refused) continue;
      const outcome = await this.send(waiting);
      if (outcome === 'unreachable') return true;
      if (outcome === 'later') left = true;
    }
    return left;
  }

  private async send(waiting: SecurityMail): Promise<'done' | 'later' | 'unreachable'> {
    const message = await this.messageOf(waiting);
    try {
      await this.deps.mail.toAddress(waiting.to, message);
    } catch (err) {
      const at = this.now();
      const answer = answerOf(err);
      const refused = answer !== undefined && answer >= 500;
      await this.deps.store.securityMailTried(waiting.id, { at, error: (err as Error).message, ...(refused ? { refusedUntil: keptUntil(at, REFUSED_MAILS_KEPT_DAYS) } : {}) });
      this.deps.log(`[security-mail] "${message.subject}" for ${waiting.ownerId} was not sent: ${(err as Error).message}; ${refused ? 'the mail server refused it for good, so it is not tried again' : 'it is tried again'}`);
      if (refused) return 'done';
      return answer === undefined ? 'unreachable' : 'later';
    }
    await this.deps.store.securityMailSent(waiting.id);
    return 'done';
  }

  private async messageOf(waiting: SecurityMail): Promise<MailMessage> {
    const { event } = waiting;
    const account = await this.deps.store.getUserById(event.ownerId);
    const koalaOwner = event.koala ? (await this.deps.store.getUserById(event.koala.ownerId))?.email : undefined;
    return securityMail(event, { rootUrl: this.deps.rootUrl, to: waiting.to, hasPassword: Boolean(account?.passwordHash), koalaOwner });
  }

  async unsent(): Promise<UnsentMail[]> {
    return (await this.deps.store.securityMails()).filter((mail) => mail.attempts > 0).map((mail) => ({
      id: mail.id,
      to: mail.to,
      subject: securityMail(mail.event, { rootUrl: this.deps.rootUrl, to: mail.to, hasPassword: true }).subject,
      at: mail.event.at,
      attempts: mail.attempts,
      ...(mail.lastTriedAt ? { lastTriedAt: mail.lastTriedAt } : {}),
      why: mail.lastError ?? '',
      trying: !mail.refused,
    }));
  }
}
