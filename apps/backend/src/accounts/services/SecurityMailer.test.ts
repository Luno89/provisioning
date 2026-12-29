import { describe, expect, it } from 'vitest';
import type { MailMessage } from '../../platform/index.js';
import type { UserMetadata } from '../../platform/lib/types.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { SecurityEvents } from './SecurityEvents.js';
import { SecurityMailer } from './SecurityMailer.js';

const person = (id: string, extra: Partial<UserMetadata> = {}): UserMetadata => ({ id, email: `${id}@example.com`, passwordHash: 'h', twoFactorEnabled: false, emailVerified: true, createdAt: 't', ...extra });

const refusal = (responseCode: number, said: string): Error => Object.assign(new Error(said), { code: 'EENVELOPE', responseCode });
const unreachable = (): Error => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ESOCKET' });

async function set() {
  const db = memoryDatabase();
  await db.accounts.saveUser(person('ann'));
  await db.accounts.saveUser(person('bo'));
  const events = new SecurityEvents({ store: db.accounts });
  const sent: Array<{ to: string } & MailMessage> = [];
  const said: string[] = [];
  const answers: Array<(to: string) => Error | undefined> = [];
  let heard: (() => void) | undefined;
  const mail = {
    toAddress: async (to: string, message: MailMessage) => {
      const failed = answers[0]?.(to);
      if (failed) throw failed;
      sent.push({ to, ...message });
      heard?.();
    },
  };
  const retries: Array<() => void> = [];
  const again = { get seconds() { return 5; }, take: () => 5, atLeast: () => undefined, reset: () => { said.push('reset'); }, after: async () => undefined, later: (run: () => void) => { retries.push(run); return setTimeout(() => undefined, 0); } };
  const mailer = new SecurityMailer({ store: db.accounts, mail, rootUrl: 'https://koala.example', log: (line) => said.push(line), now: () => new Date('2026-12-29T15:00:00.000Z'), again });
  return { db, events, mailer, sent, said, answers, retries, nextSent: () => new Promise<void>((resolve) => { heard = resolve; }) };
}

describe('sending the emails about a person\'s account', () => {
  it('sends what waited from before it started, and each new one as it is written', async () => {
    const { db, events, mailer, sent, nextSent } = await set();
    await events.record({ ownerId: 'ann', kind: 'password-changed' });
    const watching = mailer.start();
    await watching.ready;
    await mailer.settled();
    expect(sent.map(({ to, subject }) => ({ to, subject }))).toEqual([{ to: 'ann@example.com', subject: 'Your Koala password was changed' }]);
    const next = nextSent();
    await events.record({ ownerId: 'bo', kind: 'two-factor-off' });
    await next;
    await mailer.settled();
    expect(sent.at(-1)).toMatchObject({ to: 'bo@example.com' });
    expect(await db.accounts.securityMails()).toEqual([]);
    await watching.close();
  });

  it('names whose Koala was signed in to, and asks an account with no password for none', async () => {
    const { db, events, mailer, sent } = await set();
    const { passwordHash: _none, ...withoutPassword } = person('cy');
    await db.accounts.saveUser(withoutPassword);
    await events.record({ ownerId: 'cy', kind: 'signed-in', newBrowser: true, koala: { instanceId: 'i1', ownerId: 'bo' } });
    await mailer.deliver();
    expect(sent[0]!.text).toContain('Signed in to: bo@example.com\'s Koala');
    expect(sent[0]!.text).not.toContain('change your password');
  });

  it('keeps one that could not be sent with its reason, says so, and tries it again later', async () => {
    const { db, events, mailer, sent, said, answers, retries } = await set();
    answers.push(() => unreachable());
    await events.record({ ownerId: 'ann', kind: 'password-changed' });
    const watching = mailer.start();
    await watching.ready;
    await mailer.settled();
    expect(await db.accounts.securityMails()).toEqual([expect.objectContaining({ to: 'ann@example.com', attempts: 1, lastError: 'connect ECONNREFUSED', lastTriedAt: '2026-12-29T15:00:00.000Z' })]);
    expect(said.join('\n')).toContain('connect ECONNREFUSED');
    expect(said.join('\n')).not.toContain('ann@example.com');
    expect(retries).toHaveLength(1);
    answers.length = 0;
    retries[0]!();
    await mailer.settled();
    expect(sent).toHaveLength(1);
    expect(await db.accounts.securityMails()).toEqual([]);
    expect(said).toContain('reset');
    await watching.close();
  });

  it('asks a mail server that is not there once a round, not once an email', async () => {
    const { db, events, mailer, answers } = await set();
    let asked = 0;
    answers.push(() => { asked += 1; return unreachable(); });
    await events.record({ ownerId: 'ann', kind: 'password-changed' });
    await events.record({ ownerId: 'bo', kind: 'password-changed' });
    await mailer.deliver();
    expect(asked).toBe(1);
    expect((await db.accounts.securityMails()).map((mail) => mail.attempts).sort()).toEqual([0, 1]);
  });

  it('stops trying an address the mail server refuses for good, keeping it for the operator, and still sends the others', async () => {
    const { db, events, mailer, sent, answers } = await set();
    answers.push((to) => (to === 'ann@example.com' ? refusal(550, 'no such mailbox') : undefined));
    await events.record({ ownerId: 'ann', kind: 'password-changed' });
    await events.record({ ownerId: 'bo', kind: 'password-changed' });
    await mailer.deliver();
    await mailer.deliver();
    expect(sent.map(({ to }) => to)).toEqual(['bo@example.com']);
    expect(await db.accounts.securityMails()).toEqual([expect.objectContaining({ attempts: 1, refused: true, lastError: 'no such mailbox', expiresAt: new Date('2027-01-28T15:00:00.000Z') })]);
  });

  it('tries again an address the mail server refuses for now, and goes on to the others', async () => {
    const { db, events, mailer, sent, answers } = await set();
    answers.push((to) => (to === 'ann@example.com' ? refusal(451, 'greylisted') : undefined));
    await events.record({ ownerId: 'ann', kind: 'password-changed' });
    await events.record({ ownerId: 'bo', kind: 'password-changed' });
    await mailer.deliver();
    expect(sent.map(({ to }) => to)).toEqual(['bo@example.com']);
    const [waiting] = await db.accounts.securityMails();
    expect(waiting).toMatchObject({ lastError: 'greylisted' });
    expect(waiting).not.toHaveProperty('refused');
  });

  it('tells the operator which emails did not go out, to whom, about what and why, and nothing of what they say', async () => {
    const { events, mailer, answers } = await set();
    answers.push((to) => (to === 'ann@example.com' ? refusal(550, 'no such mailbox') : undefined));
    expect(await mailer.unsent()).toEqual([]);
    await events.record({ ownerId: 'ann', kind: 'password-changed', address: '203.0.113.4' });
    expect(await mailer.unsent()).toEqual([]);
    await mailer.deliver();
    const [row, ...more] = await mailer.unsent();
    expect(more).toEqual([]);
    expect(row).toEqual({ id: row!.id, to: 'ann@example.com', subject: 'Your Koala password was changed', at: row!.at, attempts: 1, lastTriedAt: '2026-12-29T15:00:00.000Z', why: 'no such mailbox', trying: false });
  });
});
