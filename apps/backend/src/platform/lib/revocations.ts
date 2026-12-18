export type RevokedBecause = 'signed-out-everywhere' | 'password-or-2fa' | 'account-removed' | 'removed-from-project';

export const REVOKED_BECAUSE: readonly RevokedBecause[] = ['signed-out-everywhere', 'password-or-2fa', 'account-removed', 'removed-from-project'];

export const REVOKED_SAID: Readonly<Record<RevokedBecause, string>> = {
  'signed-out-everywhere': 'they signed out everywhere',
  'password-or-2fa': 'their password or two-factor sign-in changed',
  'account-removed': 'their account is being removed',
  'removed-from-project': 'they were removed from the project',
};

export interface KeptSession {
  session: string;
  rootSid: string;
  browser?: string | undefined;
}

export interface AccessRevoked {
  personId: string;
  because: RevokedBecause;
  at: string;
  kept?: KeptSession | undefined;
  projectId?: string | undefined;
}

export const revocationShaped = (value: unknown): value is AccessRevoked => {
  const event = value as Partial<AccessRevoked> | undefined;
  return typeof event?.personId === 'string' && event.personId.length > 0
    && typeof event.at === 'string' && !Number.isNaN(Date.parse(event.at))
    && REVOKED_BECAUSE.includes(event.because as RevokedBecause)
    && (event.because !== 'removed-from-project' || (typeof event.projectId === 'string' && event.projectId.length > 0));
};
