import { LOCKOUT, TWO_FACTOR_LOCKOUT, type LockoutRule } from '../../platform/lib/http-limits.js';

export type LockKind = 'password-locked' | 'codes-locked';

export interface LockNotice {
  title: string;
  body: string;
  path: string;
  tag: string;
}

const minutesOf = (rule: LockoutRule): number => Math.round(rule.forMs / 60_000);

const ADVICE = 'If it was not you, you may want to change your password on your account page.';
const PATH = '/#/account';

export function lockNotice(kind: LockKind, address: string | undefined): LockNotice {
  const from = address ? `from ${address}` : 'from an address we could not tell';
  if (kind === 'codes-locked') {
    return {
      title: 'Wrong codes were entered for your account',
      body: `A wrong code was entered for your Koala account ${TWO_FACTOR_LOCKOUT.after} times ${from}, so no code is accepted for ${minutesOf(TWO_FACTOR_LOCKOUT)} minutes. ${ADVICE}`,
      path: PATH,
      tag: 'codes-locked',
    };
  }
  return {
    title: 'Your account is locked to other browsers',
    body: `Someone tried your Koala password ${LOCKOUT.after} times ${from}, so your account is locked to other browsers for ${minutesOf(LOCKOUT)} minutes. A browser you have signed in on before can still sign in. ${ADVICE}`,
    path: PATH,
    tag: 'account-locked',
  };
}
