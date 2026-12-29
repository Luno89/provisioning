import { containing } from './test-matchers.js';
import { describe, expect, it } from 'vitest';
import { alertMail, emailWanted, mailProblem, TEST_MAIL } from './mail.js';
import { emailWayFrom } from './email-way.js';
import type { AlertEpisode } from '../../monitoring/lib/monitoring-records.js';

const episode: AlertEpisode = { id: 'e1', ownerId: 'o', clusterId: 'c', key: 'k', name: 'Koala_down', summary: 'books has not answered for 5 minutes', about: { kind: 'app', deploymentId: 'books' }, startedAt: '2026-10-17T10:00:00Z' };

describe('which alerts are emailed', () => {
  it('sends every one, only the ones that say something is down, or none', () => {
    expect(emailWanted('all', { name: 'NodeMemoryHighUtilization' })).toBe(true);
    expect(emailWanted('down', { name: 'NodeMemoryHighUtilization' })).toBe(false);
    for (const name of ['Koala_koala_down', 'Root_process_down', 'Root_service_down']) expect(emailWanted('down', { name })).toBe(true);
    expect(emailWanted('down', { name: 'Koala_down' })).toBe(true);
    expect(emailWanted('down', { name: 'AppProbeDown' })).toBe(true);
    expect(emailWanted('off', { name: 'AppProbeDown' })).toBe(false);
  });
});

describe('an alert email', () => {
  it('says what fired and links to the app\'s own page, where its health is', () => {
    const mail = alertMail(episode, 'fired', 'https://app.koala.dev/');
    expect(mail.subject).toBe('Alert: books has not answered for 5 minutes');
    expect(mail.text).toContain('See its health: https://app.koala.dev/#/apps/books\n');
  });

  it('links an alert about Koala itself, or root, to the page that shows its health, and a cluster\'s to the cluster', () => {
    expect(alertMail({ ...episode, about: { kind: 'koala' } }, 'fired', 'https://app.koala.dev').text).toContain('See its health: https://app.koala.dev/#/settings/koala\n');
    expect(alertMail(episode, 'fired', 'https://app.koala.dev').text).toContain('email alerts are on in Settings › Alerts.');
    expect(alertMail({ ...episode, about: { kind: 'cluster' }, clusterId: 'c1' }, 'fired', 'https://app.koala.dev').text).toContain('See its health: https://app.koala.dev/#/machines/c1/details');
  });

  it('says when it resolved', () => {
    expect(alertMail({ ...episode, resolvedAt: '2026-10-17T10:09:00Z' }, 'resolved', undefined)).toMatchObject({ subject: 'Resolved: books has not answered for 5 minutes', text: containing('resolved at 2026-10-17T10:09:00Z') });
  });
});

describe('the test email', () => {
  it('names the notifications a Koala and root both have, not a Settings page root lacks', () => {
    expect(TEST_MAIL.text).toBe('This is the test email you asked for under Notifications. Alerts will arrive like this.');
  });
});

describe('a message an instance asks root to send', () => {
  it('has a one-line subject and some text', () => {
    expect(mailProblem({ subject: 'Hi', text: 'there' })).toBeUndefined();
    expect(mailProblem({ subject: 'Hi\r\nBcc: someone@else', text: 'x' })).toBe('subject is one line');
    expect(mailProblem({ subject: 'Hi', text: '' })).toBe('text is up to 20000 characters');
  });
});

describe('how a backend sends email', () => {
  it('sends through SMTP when it is set up, from root\'s own domain, never the people\'s', () => {
    expect(emailWayFrom({ MAIL_SMTP_URL: 'smtp://127.0.0.1:2525', DOMAIN: 'koala.dev', INGRESS_DOMAIN: 'koala.app' }, { role: 'root' })).toEqual({ kind: 'smtp', url: 'smtp://127.0.0.1:2525', from: 'Koala <alerts@koala.dev>' });
  });

  it('says why it cannot when nothing is set up', () => {
    expect(emailWayFrom({}, { role: 'root' })).toEqual({ kind: 'none', why: 'email is not set up on this platform (MAIL_SMTP_URL is unset)' });
  });

  it('asks root on an instance, never sending itself', () => {
    expect(emailWayFrom({ MAIL_SMTP_URL: 'smtp://x' }, { role: 'instance', instance: { id: 'i1', ownerId: 'o', rootUrl: 'https://app.koala.dev' } })).toEqual({ kind: 'root', rootUrl: 'https://app.koala.dev', instanceId: 'i1' });
  });
});
