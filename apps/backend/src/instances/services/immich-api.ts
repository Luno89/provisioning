import { randomBytes } from 'node:crypto';
import type { AppApiSetUp } from '../../infrastructure/index.js';
import type { AppAdmin, AppApiAdapter, AppHttp } from './app-apis.js';

export const IMMICH_ADMIN_EMAIL = 'koala@koala.invalid';

export const IMMICH_KEY_PERMISSIONS = ['systemConfig.read', 'systemConfig.update', 'adminUser.read', 'adminUser.delete'] as const;

interface ImmichUser {
  id: string;
  oauthId: string;
  deletedAt: string | null;
}

async function answered<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) throw new Error(`Immich refused to ${what}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

const json = (method: string, body: unknown, headers: Record<string, string> = {}): RequestInit =>
  ({ method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

const withKey = (apiKey: string): Record<string, string> => ({ 'x-api-key': apiKey });

async function made(http: AppHttp, held: AppAdmin, keep: (admin: AppAdmin) => Promise<void>): Promise<string> {
  if (held.apiKey) return held.apiKey;
  const password = held.password ?? randomBytes(24).toString('base64url');
  if (!held.password) {
    await keep({ password });
    const signedUp = await http('/api/auth/admin-sign-up', json('POST', { email: IMMICH_ADMIN_EMAIL, password, name: 'Koala' }));
    if (!signedUp.ok) {
      throw new Error(`Immich already has an administrator Koala did not make, so Koala cannot set sign-in through root up in it (${signedUp.status} ${(await signedUp.text()).slice(0, 200)})`);
    }
  }
  const { accessToken } = await answered<{ accessToken: string }>(
    await http('/api/auth/login', json('POST', { email: IMMICH_ADMIN_EMAIL, password })),
    'let Koala sign in as the administrator it made',
  );
  const { secret } = await answered<{ secret: string }>(
    await http('/api/api-keys', json('POST', { name: 'Koala', permissions: IMMICH_KEY_PERMISSIONS }, { authorization: `Bearer ${accessToken}` })),
    'give Koala a key to its API',
  );
  await keep({ apiKey: secret });
  return secret;
}

export function immichSignInConfig(config: Record<string, unknown>, given: AppApiSetUp): Record<string, unknown> {
  return {
    ...config,
    oauth: {
      ...(config.oauth as Record<string, unknown>),
      enabled: true,
      autoLaunch: true,
      autoRegister: true,
      buttonText: 'Sign in with Koala',
      issuerUrl: given.issuer,
      clientId: given.clientId,
      clientSecret: given.clientSecret,
      tokenEndpointAuthMethod: 'client_secret_basic',
      scope: 'openid email profile',
      signingAlgorithm: 'RS256',
      profileSigningAlgorithm: 'none',
      roleClaim: given.roleClaim,
      mobileOverrideEnabled: false,
      allowInsecureRequests: new URL(given.issuer).protocol === 'http:',
    },
    passwordLogin: { enabled: false },
  };
}

export const immichApi: AppApiAdapter = {
  async setUp(http, given, held, keep) {
    const apiKey = await made(http, held, keep);
    const config = await answered<Record<string, unknown>>(await http('/api/system-config', { headers: withKey(apiKey) }), 'show Koala its settings');
    await answered(await http('/api/system-config', json('PUT', immichSignInConfig(config, given), withKey(apiKey))), 'take sign-in through root');
  },

  async removeForGood(http, apiKey, { sub }) {
    const users = await answered<ImmichUser[]>(await http('/api/admin/users?withDeleted=true', { headers: withKey(apiKey) }), 'list its people');
    const theirs = users.find((user) => user.oauthId === sub);
    if (!theirs || theirs.deletedAt) return;
    await answered(await http(`/api/admin/users/${encodeURIComponent(theirs.id)}`, json('DELETE', { force: true }, withKey(apiKey))), `delete the account of ${sub}`);
  },
};
