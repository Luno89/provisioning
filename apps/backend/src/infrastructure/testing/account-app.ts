import type { AppSignIn } from '../index.js';
import type { Database } from '../../platform/index.js';

export const ACCOUNT_APP = 'navidrome';

export const ACCOUNT_APP_SIGN_IN = {
  method: 'account',
  delivery: [
    { kind: 'env', map: { MUSIC_WELCOME: { value: '<a href="/.koala/auth/start">Sign in with Koala</a>' } } },
    { kind: 'api' },
  ],
  appRoles: { claim: 'koala_role', normal: 'user', admin: 'admin', values: { user: 'user', admin: 'admin' } },
  accounts: { endSessions: 'api', disable: 'api', admit: 'at-hand-over', removeForGood: 'api' },
  api: { adapter: 'music', service: 'music', port: 4533 },
  note: 'Phone apps for it do not work.',
  addressInConfig: false,
} as const satisfies AppSignIn;

export async function saveAccountApp(db: Pick<Database, 'infrastructure'>): Promise<void> {
  await db.infrastructure.saveAppSpec({ id: ACCOUNT_APP, builtIn: true, createdAt: '2026-12-27T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z', signIn: ACCOUNT_APP_SIGN_IN });
}
