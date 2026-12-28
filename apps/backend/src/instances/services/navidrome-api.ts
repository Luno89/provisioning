import { randomBytes } from 'node:crypto';
import { KeepsItsOwnLogin } from '../lib/app-accounts.js';
import type { AppSession } from '../lib/app-session-page.js';
import type { AccountAppAdapter, AccountFound, AppAdmin, AppHttp, AppPerson, HeldAccount } from './app-apis.js';

const ADMIN = 'koala';
const SESSION_PARTS = ['id', 'name', 'username', 'token', 'subsonicSalt', 'subsonicToken'] as const;

type NavidromeRole = 'admin' | 'user';

interface RoleFlag {
  isAdmin: boolean;
}

const roleIn = ({ isAdmin }: RoleFlag): NavidromeRole => (isAdmin ? 'admin' : 'user');

const flagOf = (role: NavidromeRole): RoleFlag => ({ isAdmin: role === 'admin' });

type SignedIn = Record<(typeof SESSION_PARTS)[number], string> & RoleFlag;

interface NavidromeUser extends RoleFlag {
  id: string;
  userName: string;
  email: string;
}

interface NavidromePlayer {
  id: string;
  userId: string;
  hasApiKey: boolean;
}

type KeepAccount = (held: HeldAccount) => Promise<void>;

const generated = (): string => randomBytes(32).toString('base64url');

const asking = (method: string, body?: unknown, token?: string): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json', ...(token ? { 'x-nd-authorization': `Bearer ${token}` } : {}) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

async function answered(answer: Response, what: string): Promise<Response> {
  if (!answer.ok) throw new Error(`Navidrome refused to ${what}: ${answer.status} ${(await answer.text()).slice(0, 300)}`);
  return answer;
}

async function signedIn(http: AppHttp, username: string, password: string): Promise<SignedIn | undefined> {
  const answer = await http('/auth/login', asking('POST', { username, password }));
  if (answer.status === 401) return undefined;
  const session = (await (await answered(answer, `sign ${username} in`)).json()) as SignedIn;
  const missing = SESSION_PARTS.find((part) => typeof session[part] !== 'string' || session[part] === '');
  if (missing) throw new Error(`Navidrome signed ${username} in without its ${missing}, so Koala cannot hand the session on`);
  return session;
}

const notItsAdministrator = (): Error =>
  new Error(`Navidrome no longer takes the password of the administrator "${ADMIN}" that Koala made: someone changed or removed that account inside Navidrome, so Koala cannot manage people there`);

async function asAdmin(http: AppHttp, password: string): Promise<string> {
  const session = await signedIn(http, ADMIN, password);
  if (!session) throw notItsAdministrator();
  return session.token;
}

const userAt = (id: string): string => `/api/user/${encodeURIComponent(id)}`;

async function named(answer: Response, username: string, what: string): Promise<Response> {
  if (answer.status === 400 && ((await answer.clone().json()) as { errors?: { userName?: string } }).errors?.userName) {
    throw new Error(`Navidrome already has an account named ${username} that Koala did not make for them; rename or remove it in Navidrome`);
  }
  return answered(answer, what);
}

async function withPassword(http: AppHttp, token: string, user: NavidromeUser, password: string): Promise<void> {
  await answered(await http(userAt(user.id), asking('PUT', { ...user, password }, token)), `change the password of ${user.userName}`);
}

const sessionFor = (session: SignedIn): AppSession => ({
  set: {
    token: session.token,
    userId: session.id,
    name: session.name,
    username: session.username,
    role: roleIn(session) === 'admin' ? 'admin' : 'regular',
    'subsonic-salt': session.subsonicSalt,
    'subsonic-token': session.subsonicToken,
    'is-authenticated': 'true',
  },
  clear: ['avatar'],
});

async function accountOf(http: AppHttp, { account, password, email, formerEmails = [] }: AppPerson): Promise<string | undefined> {
  if (account || !password) return account;
  for (const username of [...(email ? [email] : []), ...formerEmails]) {
    const session = await signedIn(http, username, password);
    if (session) return session.id;
  }
  return undefined;
}

async function userOf(http: AppHttp, token: string, person: AppPerson): Promise<NavidromeUser | undefined> {
  const id = await accountOf(http, person);
  if (!id) return undefined;
  const answer = await http(userAt(id), asking('GET', undefined, token));
  if (answer.status === 404) return undefined;
  return (await (await answered(answer, 'show an account Koala made')).json()) as NavidromeUser;
}

async function made(http: AppHttp, token: string, username: string, role: NavidromeRole, keep: KeepAccount): Promise<{ user: NavidromeUser; password: string }> {
  const password = generated();
  await keep({ password });
  const answer = await http('/api/user', asking('POST', { userName: username, name: username, email: username, password, ...flagOf(role) }, token));
  const { id } = (await (await named(answer, username, `make an account for ${username}`)).json()) as { id: string };
  await keep({ account: id, password });
  return { user: { id, userName: username, email: username, ...flagOf(role) }, password };
}

async function broughtUpToDate(http: AppHttp, token: string, user: NavidromeUser, username: string, role: NavidromeRole): Promise<NavidromeUser> {
  const wanted = { ...user, userName: username, email: username, ...flagOf(role) };
  if (user.userName !== username || user.email !== username || roleIn(user) !== role) {
    await named(await http(userAt(user.id), asking('PUT', wanted, token)), username, `change the account of ${username}`);
  }
  return wanted;
}

async function shutOut(http: AppHttp, adminPassword: string, person: AppPerson): Promise<AccountFound> {
  const token = await asAdmin(http, adminPassword);
  const user = await userOf(http, token, person);
  if (!user) return undefined;
  await withPassword(http, token, user, generated());
  const players = (await (await answered(await http('/api/player', asking('GET', undefined, token)), 'list the apps people connected')).json()) as NavidromePlayer[];
  for (const player of players.filter((one) => one.userId === user.id && one.hasApiKey)) {
    await answered(await http(`/api/player/${encodeURIComponent(player.id)}`, asking('PUT', { ...player, apiKey: '' }, token)), `take back an app key of ${user.userName}`);
  }
  return user.id;
}

export const navidromeApi = {
  async takeOver(http: AppHttp, held: AppAdmin, keep: (admin: AppAdmin) => Promise<void>): Promise<void> {
    if (held.password && await signedIn(http, ADMIN, held.password)) return;
    const password = held.password || generated();
    if (!held.password) await keep({ password });
    const answer = await http('/auth/createAdmin', asking('POST', { username: ADMIN, password }));
    if (answer.status === 403) throw held.password ? notItsAdministrator() : new KeepsItsOwnLogin('Navidrome already has accounts Koala did not make, so it keeps them and its own login');
    await answered(answer, 'make Koala its administrator');
  },

  async handOver(http: AppHttp, adminPassword: string, person: AppPerson, role: string | readonly string[], keep: KeepAccount): Promise<AppSession> {
    const { email } = person;
    if (!email) throw new Error(`this Koala no longer knows the email of ${person.sub}, and Navidrome names an account by it`);
    const as = role === 'admin' ? 'admin' : 'user';
    const token = await asAdmin(http, adminPassword);
    const found = await userOf(http, token, person);
    const { user, password } = found
      ? { user: await broughtUpToDate(http, token, found, email, as), password: person.password }
      : await made(http, token, email, as, keep);
    if (found && found.id !== person.account) await keep({ account: found.id, password });
    const session = password ? await signedIn(http, email, password) : undefined;
    if (session) return sessionFor(session);
    const given = generated();
    await keep({ account: user.id, password: given });
    await withPassword(http, token, user, given);
    const again = await signedIn(http, email, given);
    if (!again) throw new Error(`Navidrome does not take the password Koala just gave ${email}`);
    return sessionFor(again);
  },

  endSessions: shutOut,
  disable: shutOut,

  async removeForGood(http: AppHttp, adminPassword: string, person: AppPerson): Promise<void> {
    const token = await asAdmin(http, adminPassword);
    const id = await accountOf(http, person);
    if (!id) return;
    const answer = await http(userAt(id), asking('DELETE', undefined, token));
    if (answer.status !== 404) await answered(answer, `delete the account of ${person.email ?? person.sub}`);
  },
} satisfies AccountAppAdapter;
