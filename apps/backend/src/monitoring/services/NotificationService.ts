import {
  DEFAULT_EMAIL, alertMail, emailWanted, isEmailChoice, rootAlertMail, type EmailChoice, type NotificationSettings,
  type MailService,
} from '../../platform/index.js';
import type { AlertEpisode } from '../lib/monitoring-records.js';
import { ROOT_SECURITY_EVENT } from '../lib/root-alerts.js';
import type { MonitoringStore } from '../store.js';
import { alertPush, rootAlertPush } from '../lib/web-push.js';
import type { PushService } from './PushService.js';

export interface NotificationView {
  email: EmailChoice;
  available: { ok: true } | { ok: false; why: string };
}

export class NotificationService {
  constructor(private readonly deps: {
    store: Pick<MonitoringStore, 'getNotificationSettings' | 'saveNotificationSettings'>;
    mail: Pick<MailService, 'available' | 'toOwner'>;
    push?: Pick<PushService, 'toPerson'> | undefined;
    publicUrl?: string | undefined;
    atRoot?: boolean | undefined;
    now?: () => string;
    log?: (message: string) => void;
  }) {}

  async choiceOf(ownerId: string): Promise<EmailChoice> {
    return (await this.deps.store.getNotificationSettings(ownerId))?.email ?? DEFAULT_EMAIL;
  }

  async view(ownerId: string): Promise<NotificationView> {
    return { email: await this.choiceOf(ownerId), available: this.deps.mail.available() };
  }

  async set(ownerId: string, email: unknown): Promise<{ ok: true; value: NotificationView } | { ok: false; error: string }> {
    if (!isEmailChoice(email)) return { ok: false, error: 'email is off, all or down' };
    const settings: NotificationSettings = { ownerId, email, updatedAt: (this.deps.now ?? (() => new Date().toISOString()))() };
    await this.deps.store.saveNotificationSettings(settings);
    return { ok: true, value: await this.view(ownerId) };
  }

  async alert(episode: AlertEpisode, change: 'fired' | 'resolved'): Promise<boolean> {
    const mailedByRoot = episode.name === ROOT_SECURITY_EVENT;
    if (mailedByRoot && change === 'resolved') return false;
    const wanted = emailWanted(await this.choiceOf(episode.ownerId), episode);
    if (wanted && this.deps.push) {
      await this.deps.push.toPerson(episode.ownerId, this.deps.atRoot ? rootAlertPush(episode, change) : alertPush(episode, change))
        .catch((err: Error) => this.deps.log?.(`[alerts] could not push to ${episode.ownerId}: ${err.message}`));
    }
    if (!this.deps.mail.available().ok) return false;
    if (!wanted || mailedByRoot) return false;
    await this.deps.mail.toOwner(episode.ownerId, (this.deps.atRoot ? rootAlertMail : alertMail)(episode, change, this.deps.publicUrl));
    return true;
  }
}
