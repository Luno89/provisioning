import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { describe, expect, inject, it } from 'vitest';
import { authenticate } from 'mailauth';
import { waiting, untilFound } from '@koala/provision';
import { dkimValue } from '../../infrastructure/lib/mail-dns.js';
import { alertMail } from '../lib/mail.js';
import { emailWayFrom } from '../lib/email-way.js';
import { MailService } from './MailService.js';

const mail = inject('mail');
const TO = 'owner@example.com';

interface Listed { ID: string; Subject: string; To: Array<{ Address: string }>; From: { Address: string } }

const sendingThrough = (url: string): MailService => new MailService({ way: emailWayFrom({ MAIL_SMTP_URL: url, DOMAIN: mail.domain }, { role: 'root' }), emailOf: async () => TO });

const gone = (what: string, url: string): Promise<string | undefined> => new Promise((resolve) => {
  const { hostname, port } = new URL(url);
  const socket = net.connect(Number(port), hostname);
  socket.once('connect', () => { socket.destroy(); resolve(undefined); });
  socket.once('error', (err) => resolve(`${what} at ${url} no longer answers: ${err.message}`));
});

const alert = (summary: string) => alertMail({ id: 'e1', ownerId: 'o', clusterId: 'c', key: 'k', name: 'Koala_down', summary, about: { kind: 'app', deploymentId: 'books' }, startedAt: new Date().toISOString() }, 'fired', `https://app.${mail.domain}`);

describe('root\'s own mail server, the image root builds from docker/mail', () => {
  it('signs an alert Koala sends through it as the platform\'s domain, and the signature verifies against the DKIM record root publishes', async () => {
    const message = alert(`books has not answered for 5 minutes (${randomUUID()})`);
    await sendingThrough(mail.trustedSmtpUrl).toOwner('o', message);

    const listed = await untilFound('the alert in the mailbox', async () => {
      const answer = await (await fetch(`${mail.mailboxApi}/messages`)).json() as { messages: Listed[] };
      return answer.messages.find((entry) => entry.Subject === message.subject) ?? waiting(`${answer.messages.length} messages, none titled ${message.subject}`);
    }, async () => (await gone('the mail server', mail.trustedSmtpUrl)) ?? (await gone('the test mailbox', mail.mailboxApi)));
    expect(listed.To.map((to) => to.Address)).toEqual([TO]);
    expect(listed.From.Address).toBe(`alerts@${mail.domain}`);

    const raw = await (await fetch(`${mail.mailboxApi}/message/${listed.ID}/raw`)).text();
    const published = dkimValue(mail.dkimTxt);
    const result = await authenticate(raw, {
      resolver: async (name: string, type: string) => {
        if (type === 'TXT' && name === `koala._domainkey.${mail.domain}`) return [[published]];
        throw Object.assign(new Error(`no ${type} ${name}`), { code: 'ENOTFOUND' });
      },
      trustReceived: true,
    });
    expect(result.dkim.results.map((signature) => ({ result: signature.status.result, domain: signature.signingDomain }))).toEqual([{ result: 'pass', domain: mail.domain }]);
  });

  it('refuses with 554 to relay for a host it does not trust', async () => {
    const refusal = await sendingThrough(mail.outsideSmtpUrl).toAddress('anyone@example.com', alert('a relay attempt')).then(() => ({ responseCode: 250, response: 'it relayed' }), (err: unknown) => err as { responseCode?: number; response?: string });
    expect(refusal.responseCode).toBe(554);
    expect(refusal.response).toMatch(/^554 5\.7\.1 <anyone@example\.com>: .*Access denied$/);
  });
});
