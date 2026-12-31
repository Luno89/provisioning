import { isIP } from 'node:net';
import type { MailMessage, UserMetadata } from '../../platform/index.js';
import { LOCKOUT, TWO_FACTOR_LOCKOUT } from '../../platform/lib/http-limits.js';

export const SECURITY_EVENTS_KEPT_DAYS = 365;
export const REFUSED_MAILS_KEPT_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export const SECURITY_EVENT_KINDS = [
  'signed-in', 'password-changed', 'password-reset-asked', 'password-reset', 'password-locked', 'codes-locked',
  'two-factor-on', 'two-factor-off', 'two-factor-changed', 'provider-linked', 'provider-unlinked', 'email-changed',
  'machine-joined', 'machine-removed',
] as const;

export type SecurityEventKind = typeof SECURITY_EVENT_KINDS[number];

export interface SignedFrom {
  address?: string | undefined;
  device?: string | undefined;
}

export interface SignedInKoala {
  instanceId: string;
  ownerId: string;
  app?: string | undefined;
}

export interface SignedInCli {
  signIn: string;
  code?: { askedFrom?: string | undefined } | undefined;
}

export interface SecurityEvent extends SignedFrom {
  id: string;
  ownerId: string;
  kind: SecurityEventKind;
  at: string;
  by?: 'operator' | undefined;
  koala?: SignedInKoala | undefined;
  cli?: SignedInCli | undefined;
  newBrowser?: boolean | undefined;
  provider?: string | undefined;
  machine?: string | undefined;
  codesGoTo?: 'email' | 'sms' | undefined;
  emails?: { was: string; now: string } | undefined;
}

export type NewSecurityEvent = Omit<SecurityEvent, 'id' | 'at'>;

export interface SecurityMail {
  id: string;
  ownerId: string;
  to: string;
  event: SecurityEvent;
  attempts: number;
  lastTriedAt?: string | undefined;
  lastError?: string | undefined;
  refused?: boolean | undefined;
  expiresAt: Date;
}

export interface SecurityEventView extends SignedFrom {
  id: string;
  kind: SecurityEventKind;
  at: string;
  said: string;
  place?: string | undefined;
  by?: 'operator' | undefined;
  cli?: 'signed-in' | 'ended' | undefined;
}

const DEVICE_SAID_MAX = 120;

export function signedFromGiven(body: unknown): SignedFrom {
  const from = (body as { from?: { address?: unknown; device?: unknown } | null } | null | undefined)?.from;
  const address = typeof from?.address === 'string' && isIP(from.address) !== 0 ? from.address : undefined;
  const device = typeof from?.device === 'string' ? onOneLine(from.device).slice(0, DEVICE_SAID_MAX) : '';
  return { ...(address ? { address } : {}), ...(device ? { device } : {}) };
}

export const keptUntil = (at: string, days = SECURITY_EVENTS_KEPT_DAYS): Date => new Date(Date.parse(at) + days * DAY_MS);

export const onOneLine = (said: string): string => said.replace(/[\p{Cc}\s]+/gu, ' ').trim();

export function mailedTo(event: SecurityEvent, email: string): string[] {
  if (event.kind === 'signed-in' && !event.newBrowser) return [];
  const addresses = event.kind === 'email-changed' && event.emails ? [event.emails.was, event.emails.now] : [email];
  return [...new Set(addresses.filter((address) => address !== ''))];
}

type TwoFactor = Pick<UserMetadata, 'twoFactorEnabled' | 'twoFactorPhone' | 'twoFactorPreferredMethod'>;

export function twoFactorChanged(was: TwoFactor, now: TwoFactor): Pick<SecurityEvent, 'kind' | 'codesGoTo'> | undefined {
  const goesTo = (held: TwoFactor): 'email' | 'sms' => held.twoFactorPreferredMethod ?? 'email';
  if (!now.twoFactorEnabled) return was.twoFactorEnabled ? { kind: 'two-factor-off' } : undefined;
  if (!was.twoFactorEnabled) return { kind: 'two-factor-on', codesGoTo: goesTo(now) };
  const same = goesTo(was) === goesTo(now) && (goesTo(now) !== 'sms' || was.twoFactorPhone === now.twoFactorPhone);
  return same ? undefined : { kind: 'two-factor-changed', codesGoTo: goesTo(now) };
}

const minutes = (ms: number): number => Math.round(ms / 60_000);

const codesGo = (to: SecurityEvent['codesGoTo']): string => (to === 'sms' ? 'by text message' : 'by email');

const quoted = (name: string | undefined): string => `"${onOneLine(name ?? '')}"`;

const CLI_SIGNED_IN = 'The Koala CLI was signed in to your Koala account';

function cliSaid({ code }: SignedInCli, newBrowser: boolean | undefined): string {
  const how = code ? ` with a code${code.askedFrom ? `, asked for from ${code.askedFrom}` : ''}` : '';
  return `${CLI_SIGNED_IN}${how}.${newBrowser ? ' It was allowed from a browser your account had not been used in before.' : ''}`;
}

export function eventSaid(event: Pick<SecurityEvent, 'kind' | 'cli' | 'newBrowser' | 'provider' | 'machine' | 'codesGoTo' | 'emails'>): string {
  if (event.cli) return cliSaid(event.cli, event.newBrowser);
  switch (event.kind) {
    case 'signed-in': return event.newBrowser ? 'Your Koala account was signed in to from a browser it had not been used in before.' : 'Your Koala account was signed in to.';
    case 'password-changed': return 'Your Koala password was changed.';
    case 'password-reset-asked': return 'Someone asked to reset your Koala password.';
    case 'password-reset': return 'Your Koala password was reset with a code we emailed you.';
    case 'password-locked': return `Someone tried your Koala password ${LOCKOUT.after} times, so your account is locked to other browsers for ${minutes(LOCKOUT.forMs)} minutes. A browser you have signed in on before can still sign in.`;
    case 'codes-locked': return `A wrong code was entered for your Koala account ${TWO_FACTOR_LOCKOUT.after} times, so no code is accepted for ${minutes(TWO_FACTOR_LOCKOUT.forMs)} minutes. Koala asks for a code only after your password or another way to sign in was accepted, or in a browser already signed in to your account.`;
    case 'two-factor-on': return `Two-factor sign-in was turned on for your Koala account, with codes sent ${codesGo(event.codesGoTo)}.`;
    case 'two-factor-off': return 'Two-factor sign-in was turned off for your Koala account.';
    case 'two-factor-changed': return `Where your Koala sign-in codes go was changed: they are now sent ${codesGo(event.codesGoTo)}.`;
    case 'provider-linked': return `${onOneLine(event.provider ?? '')} was linked to your Koala account, and can now sign you in.`;
    case 'provider-unlinked': return `${onOneLine(event.provider ?? '')} was unlinked from your Koala account, and can no longer sign you in.`;
    case 'email-changed': return `The email address of your Koala account was changed from ${event.emails?.was || 'none'} to ${event.emails?.now ?? ''}.`;
    case 'machine-joined': return `A machine named ${quoted(event.machine)} was added to your Koala account.`;
    case 'machine-removed': return `The machine ${quoted(event.machine)} was removed from your Koala account.`;
  }
}

const SUBJECTS: Record<SecurityEventKind, string> = {
  'signed-in': 'Your Koala account was used in a new browser',
  'password-changed': 'Your Koala password was changed',
  'password-reset-asked': 'Someone asked to reset your Koala password',
  'password-reset': 'Your Koala password was reset',
  'password-locked': 'Your Koala account is locked to other browsers',
  'codes-locked': 'Wrong sign-in codes were entered for your Koala account',
  'two-factor-on': 'Two-factor sign-in was turned on for your Koala account',
  'two-factor-off': 'Two-factor sign-in was turned off for your Koala account',
  'two-factor-changed': 'Where your Koala sign-in codes go was changed',
  'provider-linked': 'A new way to sign in was linked to your Koala account',
  'provider-unlinked': 'A way to sign in was unlinked from your Koala account',
  'email-changed': 'The email address of your Koala account was changed',
  'machine-joined': 'A machine was added to your Koala account',
  'machine-removed': 'A machine was removed from your Koala account',
};

export const securitySubject = (event: SecurityEvent): string => (event.cli ? CLI_SIGNED_IN : SUBJECTS[event.kind]);

const WHEN = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' });

export const whenSaid = (at: string): string => `When: ${WHEN.format(new Date(at))} UTC`;

export function fromSaid(from: SignedFrom): string {
  if (!from.device && !from.address) return 'From: a device and an address Koala could not tell';
  return `From: ${from.device ?? 'a device Koala could not tell'}, at ${from.address ?? 'an address Koala could not tell'}`;
}

export function placeSaid(koala: SignedInKoala | undefined, viewer: { ownerId: string; koalaOwner?: string | undefined }): string | undefined {
  if (!koala) return undefined;
  const whose = koala.ownerId === viewer.ownerId ? 'your own Koala' : viewer.koalaOwner ? `${viewer.koalaOwner}'s Koala` : 'a Koala whose owner has no account here any more';
  return koala.app ? `${onOneLine(koala.app)} on ${whose}` : whose;
}

export const accountPage = (rootUrl: string): string => `${rootUrl}/#/account`;

export interface MailedTo {
  rootUrl: string;
  to: string;
  hasPassword: boolean;
  koalaOwner?: string | undefined;
}

function ifNotYou(event: SecurityEvent, mailed: MailedTo): string[] {
  const page = accountPage(mailed.rootUrl);
  if (event.kind === 'email-changed' && event.emails?.was === mailed.to) {
    return [`If it was not you: tell whoever runs ${mailed.rootUrl} at once. This address no longer signs in to your account, so you cannot undo this yourself at ${page}.`];
  }
  const secured = mailed.hasPassword
    ? `1. Open ${page}, sign out every other browser and change your password.`
    : `1. Open ${page} and sign out every other browser. Your account has no password, so also check that nobody else can use the Google, GitHub or other account you sign in with.`;
  return [
    'If it was not you:',
    secured,
    `2. If you cannot sign in, choose "Forgot password" at ${mailed.rootUrl}.`,
    ...(event.kind === 'machine-joined' ? ['3. Remove the machine on its page under Machines in your Koala.'] : []),
    ...(event.cli ? [`3. Sign the Koala CLI out under Security at ${page}.`] : []),
  ];
}

export function securityMail(event: SecurityEvent, mailed: MailedTo): MailMessage {
  const place = placeSaid(event.koala, { ownerId: event.ownerId, koalaOwner: mailed.koalaOwner });
  return {
    subject: securitySubject(event),
    text: [
      eventSaid(event),
      '',
      whenSaid(event.at),
      event.by === 'operator' ? `By: whoever runs ${mailed.rootUrl}` : fromSaid(event),
      ...(event.kind === 'signed-in' ? [`Signed in to: ${place ?? `your account at ${mailed.rootUrl}`}`] : []),
      '',
      'If this was you, there is nothing to do.',
      '',
      ...ifNotYou(event, mailed),
      '',
      'Koala always sends emails about the security of your account; they cannot be turned off.',
    ].join('\n'),
  };
}

export function eventView(event: SecurityEvent, viewer: { ownerId: string; koalaOwner?: string | undefined; cliSignedIn: ReadonlySet<string> }): SecurityEventView {
  const place = placeSaid(event.koala, viewer);
  return {
    id: event.id,
    kind: event.kind,
    at: event.at,
    ...(event.address ? { address: event.address } : {}),
    ...(event.device ? { device: event.device } : {}),
    said: eventSaid(event),
    ...(place ? { place } : {}),
    ...(event.by ? { by: event.by } : {}),
    ...(event.cli ? { cli: viewer.cliSignedIn.has(event.cli.signIn) ? 'signed-in' as const : 'ended' as const } : {}),
  };
}
