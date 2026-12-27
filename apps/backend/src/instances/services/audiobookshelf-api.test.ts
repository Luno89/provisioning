import { describe, expect, it } from 'vitest';
import type { AppApiSetUp } from '../../infrastructure/index.js';
import { CannotBeDone } from '../lib/app-accounts.js';
import type { AppAdmin, AppHttp, AppPerson } from './app-apis.js';
import { audiobookshelfApi } from './audiobookshelf-api.js';

interface Kept { id: string; username: string; email: string | null; hasOpenIDLink: boolean; isActive: boolean; type: string; password?: string }

const linked = (id: string, email: string, over: Partial<Kept> = {}): Kept => ({ id, username: email, email, hasOpenIDLink: true, isActive: true, type: 'user', ...over });

const DISCOVERED = {
  issuer: 'https://root.example/oidc',
  authorization_endpoint: 'https://root.example/oidc/auth',
  token_endpoint: 'https://root.example/oidc/token',
  userinfo_endpoint: 'https://root.example/oidc/me',
  jwks_uri: 'https://root.example/oidc/jwks',
};

function shelf(over: { users?: Kept[]; init?: { username: string; password: string }; key?: string; keepsMethods?: string[]; refuses?: string } = {}) {
  const state = { init: over.init, key: over.key, users: over.users ?? [], settings: {} as Record<string, unknown> };
  const answer = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  const http: AppHttp = async (path, init = {}) => {
    const sent = init.body ? JSON.parse(init.body as string) as Record<string, unknown> : {};
    const auth = new Headers(init.headers).get('authorization');
    const asked = `${init.method ?? 'GET'} ${path}`;
    if (over.refuses && asked.startsWith(over.refuses)) return answer('it is busy', 503);
    if (asked === 'GET /status') return answer({ isInit: state.init !== undefined });
    if (asked === 'POST /init') {
      state.init = sent.newRoot as { username: string; password: string };
      return answer('OK');
    }
    if (asked === 'POST /login') {
      return sent.username === state.init?.username && sent.password === state.init?.password ? answer({ user: { id: 'root-1', accessToken: 'admin-token' } }) : answer('Unauthorized', 401);
    }
    if (asked === 'POST /api/api-keys') {
      if (auth !== 'Bearer admin-token' || sent.userId !== 'root-1') return answer('Forbidden', 403);
      state.key = 'made-key';
      return answer({ apiKey: { apiKey: state.key } });
    }
    if (!state.key || auth !== `Bearer ${state.key}`) return answer('Unauthorized', 401);
    if (asked === `GET /auth/openid/config?issuer=${encodeURIComponent(DISCOVERED.issuer)}`) return answer(DISCOVERED);
    if (asked === 'PATCH /api/auth-settings') {
      state.settings = sent;
      return answer({ serverSettings: { authActiveAuthMethods: over.keepsMethods ?? sent.authActiveAuthMethods } });
    }
    if (asked === 'GET /api/users') return answer({ users: state.users.map(({ password: _password, ...user }) => user) });
    const user = state.users.find((one) => path === `/api/users/${one.id}`);
    if (!user) return answer('Not found', 404);
    if (init.method === 'DELETE') state.users = state.users.filter((one) => one !== user);
    else Object.assign(user, sent);
    return answer({ success: true });
  };
  return { http, state };
}

const given = { issuer: DISCOVERED.issuer, clientId: 'app-sso-1', clientSecret: 'secret-1', roleClaim: 'groups' } as AppApiSetUp;

const KEY = 'held-key';
const lee: AppPerson = { sub: 'lee', email: 'lee@example.com' };
const known = ['lee@example.com', 'dee@example.com'];

describe('setting Audiobookshelf up through its API', () => {
  it('makes Koala the administrator of a new one, keeping the password before it is used and then the key, and turns root\'s sign-in on as the only one', async () => {
    const { http, state } = shelf();
    const kept: AppAdmin[] = [];
    await audiobookshelfApi.setUp(http, given, {}, async (admin) => { kept.push({ ...admin }); });
    expect(state.init?.username).toBe('koala');
    const password = state.init!.password;
    expect(password.length).toBeGreaterThanOrEqual(32);
    expect(kept).toEqual([{ password }, { password, apiKey: 'made-key' }]);
    expect(state.settings).toMatchObject({
      authActiveAuthMethods: ['openid'], authOpenIDIssuerURL: DISCOVERED.issuer, authOpenIDTokenURL: DISCOVERED.token_endpoint, authOpenIDLogoutURL: null,
      authOpenIDClientID: 'app-sso-1', authOpenIDClientSecret: 'secret-1', authOpenIDGroupClaim: 'groups', authOpenIDAutoRegister: true, authOpenIDMatchExistingBy: null,
    });
  });

  it('uses the key it holds on the next set-up and makes no other', async () => {
    const { http, state } = shelf({ init: { username: 'koala', password: 'pw' }, key: KEY });
    const kept: AppAdmin[] = [];
    await audiobookshelfApi.setUp(http, given, { password: 'pw', apiKey: KEY }, async (admin) => { kept.push(admin); });
    expect(kept).toEqual([]);
    expect(state.key).toBe(KEY);
    expect(state.settings).toMatchObject({ authOpenIDClientID: 'app-sso-1' });
  });

  it('carries on with the password it kept when the last set-up stopped before the key was made', async () => {
    const { http, state } = shelf({ init: { username: 'koala', password: 'pw' } });
    const kept: AppAdmin[] = [];
    await audiobookshelfApi.setUp(http, given, { password: 'pw' }, async (admin) => { kept.push(admin); });
    expect(kept).toEqual([{ password: 'pw', apiKey: 'made-key' }]);
    expect(state.settings).toMatchObject({ authOpenIDClientID: 'app-sso-1' });
  });

  it('says it has no way in when somebody else is its administrator, and when it did not take root\'s sign-in as the only one', async () => {
    const keep = async (): Promise<void> => undefined;
    await expect(audiobookshelfApi.setUp(shelf({ init: { username: 'bo', password: 'theirs' } }).http, given, {}, keep))
      .rejects.toThrow('Audiobookshelf already has an administrator Koala did not make');
    await expect(audiobookshelfApi.setUp(shelf({ init: { username: 'koala', password: 'pw' }, key: KEY, keepsMethods: ['local', 'openid'] }).http, given, { apiKey: KEY }, keep))
      .rejects.toThrow('Audiobookshelf kept the sign-in methods local, openid after Koala asked for root\'s alone');
  });
});

describe('what Koala does to a person\'s Audiobookshelf account through its API', () => {
  const dee = linked('a3', 'dee@example.com');
  const withLee = (over: Partial<Kept> = {}, more: Parameters<typeof shelf>[0] = {}) => shelf({ key: KEY, users: [linked('a2', 'lee@example.com', over), { ...dee }], ...more });

  it('ends their sessions by disabling the account under a password nobody has, and says which account it is', async () => {
    const { http, state } = withLee({ password: 'old' });
    expect(await audiobookshelfApi.endSessions!(http, KEY, lee, known)).toBe('a2');
    expect(state.users[0]).toMatchObject({ isActive: false });
    expect(state.users[0]!.password).toMatch(/^[\w-]{32}$/);
    expect(state.users[1]).toEqual(dee);
  });

  it('disables the account and leaves everything else about it alone', async () => {
    const { http, state } = withLee({ password: 'old' });
    expect(await audiobookshelfApi.disable!(http, KEY, lee, known)).toBe('a2');
    expect(state.users[0]).toEqual(linked('a2', 'lee@example.com', { password: 'old', isActive: false }));
  });

  it('lets them back in to the same account as the type their role names, and refuses a role that names none', async () => {
    const { http, state } = withLee({ isActive: false });
    expect(await audiobookshelfApi.admit!(http, KEY, lee, known, ['admin'])).toBe('a2');
    expect(state.users[0]).toMatchObject({ isActive: true, type: 'admin' });
    await expect(audiobookshelfApi.admit!(http, KEY, lee, known, ['editor'])).rejects.toThrow(new CannotBeDone('the role Koala holds for lee@example.com names none of Audiobookshelf\'s account types'));
  });

  it('deletes the account of someone removed for good', async () => {
    const { http, state } = withLee();
    await audiobookshelfApi.removeForGood!(http, KEY, lee, known);
    expect(state.users).toEqual([dee]);
  });

  it('does nothing for someone who has no account there', async () => {
    const { http, state } = shelf({ key: KEY, users: [{ ...dee }] });
    expect(await audiobookshelfApi.disable!(http, KEY, lee, known)).toBeUndefined();
    expect(state.users).toEqual([dee]);
  });

  it('finds the account under an email they had before, and the one it was told is theirs', async () => {
    const moved: AppPerson = { sub: 'lee', email: 'lee@example.org', formerEmails: ['lee@example.com'] };
    expect(await audiobookshelfApi.disable!(withLee().http, KEY, moved, known)).toBe('a2');
    expect(await audiobookshelfApi.disable!(withLee().http, KEY, { sub: 'lee', account: 'a2' }, known)).toBe('a2');
  });

  it('says what cannot be told, as something trying again does not change, and touches nobody\'s account', async () => {
    const { http, state } = withLee();
    const before = structuredClone(state.users);
    const moved: AppPerson = { sub: 'lee', email: 'lee@example.org' };
    const unsure = audiobookshelfApi.disable!(http, KEY, moved, ['lee@example.org', 'dee@example.com']);
    await expect(unsure).rejects.toBeInstanceOf(CannotBeDone);
    await expect(unsure).rejects.toThrow('Audiobookshelf has no account under lee@example.org, and accounts made through root under lee@example.com, which this Koala knows nobody by');
    const shared = audiobookshelfApi.disable!(http, KEY, { ...lee, sharedEmails: ['lee@example.com'] }, known);
    await expect(shared).rejects.toBeInstanceOf(CannotBeDone);
    await expect(shared).rejects.toThrow('more than one person');
    const unknown = audiobookshelfApi.disable!(http, KEY, { sub: 'lee' }, known);
    await expect(unknown).rejects.toBeInstanceOf(CannotBeDone);
    await expect(unknown).rejects.toThrow('this Koala no longer knows the email of lee');
    expect(state.users).toEqual(before);
  });

  it('says what Audiobookshelf answered when it refuses, as something to try again', async () => {
    const refused = audiobookshelfApi.disable!(withLee({}, { refuses: 'PATCH /api/users/' }).http, KEY, lee, known);
    await expect(refused).rejects.toThrow('Audiobookshelf refused to disable the account for lee@example.com: 503 it is busy');
    await expect(refused).rejects.not.toBeInstanceOf(CannotBeDone);
    await expect(audiobookshelfApi.disable!(withLee().http, 'wrong-key', lee, known)).rejects.toThrow('Audiobookshelf refused to list its accounts: 401 Unauthorized');
  });
});
