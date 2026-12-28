import { BUILT_IN_APP_SIGN_IN, type AppSignIn } from '../index.js';
import type { Database } from '../../platform/index.js';

export const BACK_CHANNEL_PATH = '/oauth/backchannel-logout';

export async function saveBackChannelApp(db: Pick<Database, 'infrastructure'>, id: string): Promise<void> {
  const { accounts: _odoo, ...odoo } = BUILT_IN_APP_SIGN_IN.odoo as Extract<AppSignIn, { method: 'oidc' }>;
  await db.infrastructure.saveAppSpec({
    id, builtIn: false, createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z',
    signIn: { ...odoo, delivery: [{ kind: 'env', map: {} }], accounts: { endSessions: { backChannelPath: BACK_CHANNEL_PATH }, disable: 'none', admit: 'at-sign-in', removeForGood: 'none' } },
  });
}
