import { healthPage, INFRASTRUCTURE_PAGE, ROOT_HEALTH_PAGE } from '@koala/engine-core/web-pages';
import type { AlertEpisode } from '../../monitoring/index.js';

export interface MailMessage {
  subject: string;
  text: string;
}

export const EMAIL_CHOICES = ['off', 'all', 'down'] as const;
export type EmailChoice = typeof EMAIL_CHOICES[number];

export interface NotificationSettings {
  ownerId: string;
  email: EmailChoice;
  updatedAt: string;
}

export const DEFAULT_EMAIL: EmailChoice = 'all';

export const isEmailChoice = (value: unknown): value is EmailChoice => typeof value === 'string' && (EMAIL_CHOICES as readonly string[]).includes(value);

const DOWN_ALERTS: ReadonlySet<string> = new Set(['AppProbeDown', 'Koala_down', 'Koala_koala_down', 'Root_process_down', 'Root_service_down', 'Root_watch_silent', 'KubeNodeNotReady', 'KubeNodeUnreachable']);

export function emailWanted(choice: EmailChoice, episode: Pick<AlertEpisode, 'name'>): boolean {
  if (choice === 'off') return false;
  if (choice === 'all') return true;
  return DOWN_ALERTS.has(episode.name);
}

const healthPageOf = ({ about, clusterId }: AlertEpisode): string => {
  switch (about.kind) {
    case 'app': return healthPage('app', about.deploymentId);
    case 'cluster': return healthPage('cluster', clusterId);
    case 'koala': return INFRASTRUCTURE_PAGE;
  }
};

function alertMailNaming(places: { health: string; choice: string }, episode: AlertEpisode, change: 'fired' | 'resolved', publicUrl: string | undefined): MailMessage {
  const ending = [
    `It started at ${episode.startedAt}.`,
    ...(publicUrl ? ['', `See its health: ${publicUrl.replace(/\/+$/, '')}/#${places.health}`] : []),
    '',
    `You get these because email alerts are on ${places.choice}.`,
  ];
  return change === 'fired'
    ? { subject: `Alert: ${episode.summary}`, text: [`${episode.summary}.`, ...ending].join('\n') }
    : { subject: `Resolved: ${episode.summary}`, text: [`${episode.summary}: resolved at ${episode.resolvedAt ?? 'now'}.`, ...ending].join('\n') };
}

export const alertMail = (episode: AlertEpisode, change: 'fired' | 'resolved', publicUrl: string | undefined): MailMessage =>
  alertMailNaming({ health: healthPageOf(episode), choice: 'in Settings → Notifications' }, episode, change, publicUrl);

export const rootAlertMail = (episode: AlertEpisode, change: 'fired' | 'resolved', publicUrl: string | undefined): MailMessage =>
  alertMailNaming({ health: ROOT_HEALTH_PAGE, choice: 'under Notifications on root\'s admin page' }, episode, change, publicUrl);

export const TEST_MAIL: MailMessage = {
  subject: 'Koala can email you',
  text: 'This is the test email you asked for under Notifications. Alerts will arrive like this.',
};

export function mailProblem(body: { subject?: unknown; text?: unknown }): string | undefined {
  if (typeof body.subject !== 'string' || !body.subject.trim() || body.subject.length > 200) return 'subject is text of up to 200 characters';
  if (/[\r\n]/.test(body.subject)) return 'subject is one line';
  if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 20_000) return 'text is up to 20000 characters';
  return undefined;
}

export const mailFrom = (domain: string): string => `Koala <alerts@${domain}>`;
