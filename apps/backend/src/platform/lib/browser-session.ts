import type { Claim } from './permissions.js';
import type { AccessRevoked } from './revocations.js';

const claimKey = (claim: Claim): string => JSON.stringify(Object.entries(claim).sort(([a], [b]) => a.localeCompare(b)));

export function sameClaims(held: readonly Claim[], renewed: readonly Claim[]): boolean {
  const keys = new Set(held.map(claimKey));
  const others = new Set(renewed.map(claimKey));
  return keys.size === others.size && [...keys].every((key) => others.has(key));
}

export interface BrowserPerson {
  sub: string;
  email: string;
  claims: Claim[];
  sessionAt: number;
  begunAt?: number | undefined;
  claimsAt?: number | undefined;
  accessExp: number;
  rootSid?: string | undefined;
  tokens: { access: string; refresh: string; id: string };
}

export interface SignInStarted {
  verifier: string;
  state: string;
  nonce: string;
  next?: string | undefined;
  confirming?: number | undefined;
}

export type Freshened = BrowserPerson | 'kept' | 'ended';

export interface PersonThroughRoot {
  due(person: BrowserPerson): boolean;
  renew(person: BrowserPerson): Promise<Freshened>;
  end(person: BrowserPerson): Promise<string>;
}

export type SessionRenewal = { kept: true } | { kept: false; person: BrowserPerson } | 'ended';

export interface RenewingSession {
  person?: BrowserPerson | undefined;
  renewing?: string | undefined;
}

export interface SessionsRenewed {
  renewed: string[];
  ended: string[];
  kept: string[];
}

export type BrowserSessionsOf = { sub: string; except?: string | undefined; begunBy?: number | undefined } | { rootSid: string };

export const BROWSER_SESSION_COOKIE = 'koala_sid';

export const BROWSER_SESSION_SECONDS = 14 * 24 * 60 * 60;

export interface SignedInFrom {
  address?: string | undefined;
  device: string;
  at: number;
}

export interface HeldSession {
  person?: Pick<BrowserPerson, 'sub' | 'rootSid' | 'begunAt'> | undefined;
  signedInFrom?: SignedInFrom | undefined;
}

export const heldOf = (session: HeldSession): HeldSession => ({
  ...(session.person ? { person: { sub: session.person.sub, ...(session.person.rootSid ? { rootSid: session.person.rootSid } : {}) } } : {}),
  ...(session.signedInFrom ? { signedInFrom: session.signedInFrom } : {}),
});

export interface SessionListed {
  current: boolean;
  address: string | null;
  device: string | null;
  signedInAt: number | null;
}

const listedOf = (id: string, held: HeldSession, current: string | undefined): SessionListed => ({
  current: id === current,
  address: held.signedInFrom?.address ?? null,
  device: held.signedInFrom?.device ?? null,
  signedInAt: held.signedInFrom?.at ?? null,
});

export const sessionsListed = (sessions: ReadonlyArray<{ id: string; held: HeldSession }>, current: string | undefined): SessionListed[] =>
  sessions.map(({ id, held }) => listedOf(id, held, current))
    .sort((a, b) => Number(b.current) - Number(a.current) || (b.signedInAt ?? -1) - (a.signedInAt ?? -1));

export const sessionsRevokedBy = (revoked: Pick<AccessRevoked, 'personId' | 'at' | 'kept'>): BrowserSessionsOf =>
  ({ sub: revoked.personId, except: revoked.kept?.session, begunBy: Date.parse(revoked.at) });

const begunBy = (begunAt: number | undefined, moment: number | undefined): boolean =>
  moment === undefined || begunAt === undefined || begunAt <= moment;

export const heldBy = (id: string, held: HeldSession, of: BrowserSessionsOf): boolean =>
  'sub' in of ? held.person?.sub === of.sub && id !== of.except && begunBy(held.person.begunAt, of.begunBy) : held.person !== undefined && held.person.rootSid === of.rootSid;

export interface HeldConfirmation {
  proof: string;
  until: number;
}

declare module 'express-session' {
  interface SessionData {
    person: BrowserPerson;
    signingIn: SignInStarted;
    signedInFrom: SignedInFrom;
    confirmation: HeldConfirmation;
  }
}
