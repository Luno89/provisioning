import { randomBytes } from 'node:crypto';
import type { AppApiSetUp } from '../../infrastructure/index.js';
import { audiobookshelfAccountOf, audiobookshelfTypeOf, type AudiobookshelfAccount } from '../lib/audiobookshelf.js';
import type { AppAdmin, AppApiAdapter, AppHttp, AppPerson } from './app-apis.js';

const ADMIN = 'koala';
const ONLY_ROOT = ['openid'];

interface OpenIdConfig {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string | null;
}

interface Account extends AudiobookshelfAccount {
  isActive: boolean;
  type: string;
}

const generated = (): string => randomBytes(24).toString('base64url');

const json = (body: unknown): RequestInit => ({ headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const bearer = (apiKey: string, init: RequestInit = {}): RequestInit => ({ ...init, headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${apiKey}` } });

async function answered(res: Response, what: string): Promise<Response> {
  if (!res.ok) throw new Error(`Audiobookshelf refused to ${what}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res;
}

const read = async <T>(res: Response, what: string): Promise<T> => (await (await answered(res, what)).json()) as T;

async function adminKey(http: AppHttp, admin: AppAdmin, keep: (admin: AppAdmin) => Promise<void>): Promise<string> {
  if (admin.apiKey) return admin.apiKey;
  if (!admin.password) throw new Error('Audiobookshelf already has an administrator Koala did not make, so Koala has no way into its API to set up sign-in through root');
  const signedIn = await read<{ user: { id: string; accessToken: string } }>(
    await http('/login', { method: 'POST', ...json({ username: ADMIN, password: admin.password }) }),
    'sign Koala\'s administrator in with the password Koala gave it',
  );
  const made = await read<{ apiKey: { apiKey: string } }>(
    await http('/api/api-keys', bearer(signedIn.user.accessToken, { method: 'POST', ...json({ name: 'Koala', userId: signedIn.user.id, isActive: true }) })),
    'give Koala a key to its API',
  );
  await keep({ ...admin, apiKey: made.apiKey.apiKey });
  return made.apiKey.apiKey;
}

async function accountOf(http: AppHttp, apiKey: string, person: AppPerson, known: readonly string[]): Promise<{ account: Account | undefined; email: string }> {
  const { email } = person;
  if (!email) throw new Error(`this Koala no longer knows the email of ${person.sub}, and Audiobookshelf knows its accounts only by email, so Koala cannot tell which one is theirs`);
  const { users } = await read<{ users: Account[] }>(await http('/api/users', bearer(apiKey)), 'list its accounts');
  const match = audiobookshelfAccountOf(users, email, known);
  if ('unsure' in match) {
    throw new Error(`Audiobookshelf has no account under ${email}, and accounts made through root under ${match.unsure.join(', ')}, which this Koala knows nobody by (as after an email changed at root); Audiobookshelf does not show which person each account is, so Koala cannot tell whether one is theirs`);
  }
  return { account: 'account' in match ? match.account : undefined, email };
}

async function changed(http: AppHttp, apiKey: string, person: AppPerson, known: readonly string[], change: RequestInit, what: string): Promise<void> {
  const { account, email } = await accountOf(http, apiKey, person, known);
  if (!account) return;
  await answered(await http(`/api/users/${encodeURIComponent(account.id)}`, bearer(apiKey, change)), `${what} for ${email}`);
}

const patched = (change: Record<string, unknown>): RequestInit => ({ method: 'PATCH', ...json(change) });

export const audiobookshelfApi: AppApiAdapter = {
  async setUp(http: AppHttp, given: AppApiSetUp, held: AppAdmin, keep: (admin: AppAdmin) => Promise<void>): Promise<void> {
    let admin = held;
    const status = await read<{ isInit: boolean }>(await http('/status'), 'say whether it is set up');
    if (!status.isInit) {
      if (!admin.password) {
        admin = { ...admin, password: generated() };
        await keep(admin);
      }
      await answered(await http('/init', { method: 'POST', ...json({ newRoot: { username: ADMIN, password: admin.password } }) }), 'make Koala its administrator');
    }
    const apiKey = await adminKey(http, admin, keep);
    const config = await read<OpenIdConfig>(await http(`/auth/openid/config?issuer=${encodeURIComponent(given.issuer)}`, bearer(apiKey)), `read root's OpenID Connect discovery at ${given.issuer}`);
    const settings = await read<{ serverSettings: { authActiveAuthMethods: string[] } }>(await http('/api/auth-settings', bearer(apiKey, { method: 'PATCH', ...json({
      authActiveAuthMethods: ONLY_ROOT,
      authOpenIDIssuerURL: config.issuer,
      authOpenIDAuthorizationURL: config.authorization_endpoint,
      authOpenIDTokenURL: config.token_endpoint,
      authOpenIDUserInfoURL: config.userinfo_endpoint,
      authOpenIDJwksURL: config.jwks_uri,
      authOpenIDLogoutURL: config.end_session_endpoint ?? null,
      authOpenIDClientID: given.clientId,
      authOpenIDClientSecret: given.clientSecret,
      authOpenIDTokenSigningAlgorithm: 'RS256',
      authOpenIDButtonText: 'Sign in with Koala',
      authOpenIDAutoLaunch: true,
      authOpenIDAutoRegister: true,
      authOpenIDMatchExistingBy: null,
      authOpenIDGroupClaim: given.roleClaim,
      authOpenIDAdvancedPermsClaim: '',
      authOpenIDSubfolderForRedirectURLs: '',
    }) })), 'take root\'s OpenID Connect settings');
    const methods = settings.serverSettings.authActiveAuthMethods;
    if (methods.length !== ONLY_ROOT.length || methods[0] !== ONLY_ROOT[0]) {
      throw new Error(`Audiobookshelf kept the sign-in methods ${methods.join(', ')} after Koala asked for root's alone, so it is not signed in to through root`);
    }
  },

  endSessions: (http, apiKey, person, known) => changed(http, apiKey, person, known, patched({ isActive: false, password: generated() }), 'end the sessions'),

  disable: (http, apiKey, person, known) => changed(http, apiKey, person, known, patched({ isActive: false }), 'disable the account'),

  async admit(http, apiKey, person, known, role) {
    const type = audiobookshelfTypeOf(role);
    if (!type) throw new Error(`the role Koala holds for ${person.email ?? person.sub} names none of Audiobookshelf's account types`);
    await changed(http, apiKey, person, known, patched({ isActive: true, type }), 'let them back in');
  },

  removeForGood: (http, apiKey, person, known) => changed(http, apiKey, person, known, { method: 'DELETE' }, 'delete the account'),};
