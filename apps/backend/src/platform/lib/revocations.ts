export type RevokedBecause = 'signed-out-everywhere' | 'password-or-2fa' | 'account-removed' | 'removed-from-project' | 'role-narrowed' | 'removed-from-app' | 'app-role-lowered';

export const REVOKED_BECAUSE: readonly RevokedBecause[] = ['signed-out-everywhere', 'password-or-2fa', 'account-removed', 'removed-from-project', 'role-narrowed', 'removed-from-app', 'app-role-lowered'];

export const ON_A_PROJECT: readonly RevokedBecause[] = ['removed-from-project', 'role-narrowed'];

export const ON_AN_APP: readonly RevokedBecause[] = ['removed-from-app', 'app-role-lowered'];

export const REVOKED_SAID: Readonly<Record<RevokedBecause, string>> = {
  'signed-out-everywhere': 'they signed out everywhere',
  'password-or-2fa': 'their password or two-factor sign-in changed',
  'account-removed': 'their account is being removed',
  'removed-from-project': 'they were removed from the project',
  'role-narrowed': 'what their role on the project lets them do was narrowed',
  'removed-from-app': 'the app was no longer shared with them',
  'app-role-lowered': 'their role on the app was lowered',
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
  appId?: string | undefined;
  left?: true | undefined;
}

const named = (value: unknown): boolean => typeof value === 'string' && value.length > 0;

export const revocationShaped = (value: unknown): value is AccessRevoked => {
  const event = value as Partial<AccessRevoked> | undefined;
  return typeof event?.personId === 'string' && event.personId.length > 0
    && typeof event.at === 'string' && !Number.isNaN(Date.parse(event.at))
    && REVOKED_BECAUSE.includes(event.because as RevokedBecause)
    && (!ON_A_PROJECT.includes(event.because as RevokedBecause) || named(event.projectId))
    && (!ON_AN_APP.includes(event.because as RevokedBecause) || named(event.appId));
};
