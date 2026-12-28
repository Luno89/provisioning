import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { KeepsItsOwnLogin } from '../lib/app-accounts.js';
import type { AppAdmin, AppHttp, AppPerson, HeldAccount } from '../services/app-apis.js';
import { navidromeApi } from '../services/navidrome-api.js';

const ANN = { sub: 'ann', email: 'ann@example.com' };
const withToken = (token: string, init: RequestInit = {}): RequestInit => ({ ...init, headers: { 'content-type': 'application/json', 'x-nd-authorization': `Bearer ${token}` } });
const holding = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

interface SetUp {
  http: AppHttp;
  password: string;
  ann: () => AppPerson;
  held: () => HeldAccount;
  handedOver: (role?: 'admin' | 'user', email?: string) => Promise<Record<string, string>>;
  answers: (session: Record<string, string>, path?: string) => Promise<number>;
  asKoala: () => Promise<string>;
  shutOut: (step: 'endSessions' | 'disable') => Promise<void>;
}

async function setUpOn(http: AppHttp): Promise<SetUp> {
  let admin: AppAdmin = {};
  await navidromeApi.takeOver(http, admin, async (kept) => { admin = kept; });
  const password = admin.password!;
  let held: HeldAccount = {};
  let formerEmails: string[] = [];
  let email = ANN.email;
  const ann = (): AppPerson => ({ ...ANN, email, formerEmails, ...held });
  return {
    http,
    password,
    ann,
    held: () => held,
    handedOver: async (role = 'user', as = email) => {
      if (as !== email) formerEmails = [...formerEmails, email];
      email = as;
      return (await navidromeApi.handOver(http, password, ann(), role, async (kept) => { held = kept; })).set;
    },
    answers: async (session, path = '/api/album') => (await http(path, withToken(session.token!))).status,
    asKoala: async () => ((await (await http('/auth/login', holding({ username: 'koala', password }))).json()) as { token: string }).token,
    shutOut: async (step) => {
      const account = await navidromeApi[step](http, password, ann());
      held = account ? { account } : {};
    },
  };
}

export function navidromeBehaviour(started: () => Promise<AppHttp>): void {
  const ready = async (): Promise<SetUp> => setUpOn(await started());

  describe('Koala as Navidrome\'s administrator', () => {
    it('makes itself the first administrator, keeping the password before it is used, and changes nothing when set up again', async () => {
      const http = await started();
      const kept: AppAdmin[] = [];
      await navidromeApi.takeOver(http, {}, async (admin) => { kept.push(admin); });
      await navidromeApi.takeOver(http, kept[0]!, async (admin) => { kept.push(admin); });
      expect(kept).toEqual([{ password: expect.stringMatching(/^[\w-]{32,}$/) as string }]);
    });

    it('carries on with the password it kept when it stopped before the administrator was made', async () => {
      const http = await started();
      await navidromeApi.takeOver(http, { password: 'kept-before-stopping' }, async () => { throw new Error('a password was already kept'); });
      expect((await http('/auth/login', holding({ username: 'koala', password: 'kept-before-stopping' }))).status).toBe(200);
    });

    it('leaves a Navidrome that already has accounts as it is, and says it keeps its own login', async () => {
      const http = await started();
      await http('/auth/createAdmin', holding({ username: 'someone', password: 'theirs' }));
      const refused = navidromeApi.takeOver(http, {}, async () => undefined);
      await expect(refused).rejects.toThrow('Navidrome already has accounts Koala did not make, so it keeps them and its own login');
      await expect(refused).rejects.toBeInstanceOf(KeepsItsOwnLogin);
      expect((await http('/auth/login', holding({ username: 'someone', password: 'theirs' }))).status).toBe(200);
    });

    it('is not taken for a Navidrome with its own login when someone changed Koala\'s own password in it', async () => {
      const { http } = await ready();
      const refused = navidromeApi.takeOver(http, { password: 'changed-inside' }, async () => undefined);
      await expect(refused).rejects.toThrow('Navidrome no longer takes the password of the administrator "koala" that Koala made');
      await expect(refused).rejects.not.toBeInstanceOf(KeepsItsOwnLogin);
    });
  });

  describe('someone signed in to Navidrome by Koala', () => {
    it('gets an account named by their email, and the session Navidrome\'s own page keeps, without its password', async () => {
      const { handedOver, answers, held } = await ready();
      const session = await handedOver();
      expect(session).toEqual({
        token: expect.any(String) as string, userId: held().account, name: ANN.email, username: ANN.email, role: 'regular',
        'subsonic-salt': expect.any(String) as string, 'subsonic-token': expect.any(String) as string, 'is-authenticated': 'true',
      });
      expect(await answers(session)).toBe(200);
      expect(await answers(session, '/api/user')).toBe(403);
      expect(JSON.stringify(session)).not.toContain(held().password);
    });

    it('comes back to the same account from another browser, and the first stays signed in', async () => {
      const { handedOver, answers, held } = await ready();
      const first = await handedOver();
      const { account } = held();
      const second = await handedOver();
      expect(held().account).toBe(account);
      expect([await answers(first), await answers(second)]).toEqual([200, 200]);
    });

    it('is its administrator while their role says so, and not after', async () => {
      const { handedOver, answers } = await ready();
      const raised = await handedOver('admin');
      expect([raised.role, await answers(raised, '/api/user')]).toEqual(['admin', 200]);
      const lowered = await handedOver('user');
      expect([lowered.role, await answers(raised, '/api/user')]).toEqual(['regular', 403]);
    });

    it('keeps their account under their new email when it changes at root', async () => {
      const { handedOver, held } = await ready();
      await handedOver();
      const { account } = held();
      expect(await handedOver('user', 'ann.new@example.com')).toMatchObject({ userId: account, username: 'ann.new@example.com' });
      expect(held().account).toBe(account);
    });

    it('is never put into an account Koala did not make for them', async () => {
      const { http, handedOver, asKoala, held } = await ready();
      await http('/api/user', withToken(await asKoala(), { method: 'POST', body: JSON.stringify({ userName: 'ANN@example.com', name: 'Ann', password: 'theirs', isAdmin: false }) }));
      const why = 'Navidrome already has an account named ann@example.com that Koala did not make for them; rename or remove it in Navidrome';
      await expect(handedOver()).rejects.toThrow(why);
      await expect(handedOver()).rejects.toThrow(why);
      expect(held().account).toBeUndefined();
    });

    it.each([
      ['their email now', ANN],
      ['the email they had then', { ...ANN, email: 'ann.new@example.com', formerEmails: [ANN.email] }],
    ])('gets the account Koala had made when it stopped before keeping which one it was, named by %s', async (_named, person) => {
      const { http, password, asKoala } = await ready();
      const made = (await (await http('/api/user', withToken(await asKoala(), { method: 'POST', body: JSON.stringify({ userName: ANN.email, name: ANN.email, password: 'kept-first', isAdmin: false }) }))).json()) as { id: string };
      const kept: HeldAccount[] = [];
      const { set } = await navidromeApi.handOver(http, password, { ...person, password: 'kept-first' }, 'user', async (account) => { kept.push(account); });
      expect(set).toMatchObject({ userId: made.id, username: person.email });
      expect(kept.at(-1)).toEqual({ account: made.id, password: 'kept-first' });
    });

    it('is signed in though someone changed their password inside Navidrome', async () => {
      const { http, handedOver, answers, asKoala, held } = await ready();
      await handedOver();
      const { account } = held();
      const koala = await asKoala();
      const shown = (await (await http(`/api/user/${account}`, withToken(koala))).json()) as object;
      await http(`/api/user/${account}`, withToken(koala, { method: 'PUT', body: JSON.stringify({ ...shown, password: 'changed-inside' }) }));
      expect(await answers(await handedOver())).toBe(200);
      expect(held().account).toBe(account);
    });

    it('gets a new account when theirs was deleted inside Navidrome', async () => {
      const { http, handedOver, answers, asKoala, held } = await ready();
      await handedOver();
      const { account } = held();
      await http(`/api/user/${account}`, withToken(await asKoala(), { method: 'DELETE' }));
      expect(await answers(await handedOver())).toBe(200);
      expect(held().account).not.toBe(account);
    });
  });

  describe('someone whose access to Navidrome ends', () => {
    it.each(['endSessions', 'disable'] as const)('is signed out of every browser, phone session and app key at once (%s), and finds their account again if they are let back in', async (step) => {
      const { http, handedOver, answers, held, shutOut } = await ready();
      const first = await handedOver();
      const second = await handedOver();
      const apiKey = `nds_${randomBytes(11).toString('hex')}`;
      const phone = async (shown: string) => ((await (await http(`/rest/ping.view?v=1.16.1&c=phone&f=json&${shown}`)).json()) as { 'subsonic-response': { status: string } })['subsonic-response'].status;
      const byKey = `apiKey=${apiKey}`;
      const byToken = `u=${encodeURIComponent(first.username!)}&s=${first['subsonic-salt']}&t=${first['subsonic-token']}`;
      await http('/api/player', withToken(first.token!, { method: 'POST', body: JSON.stringify({ name: 'phone', client: 'phone', apiKey, userId: first.userId }) }));
      expect([await phone(byKey), await phone(byToken)]).toEqual(['ok', 'ok']);
      await shutOut(step);
      expect([await answers(first), await answers(second), await phone(byKey), await phone(byToken)]).toEqual([401, 401, 'failed', 'failed']);
      expect(held()).toEqual({ account: first.userId });
      const back = await handedOver();
      expect(back.userId).toBe(first.userId);
      expect([await answers(back), await phone(byKey), await phone(byToken)]).toEqual([200, 'failed', 'failed']);
    });

    it('is removed for good with their account, and again without complaint, and every end works for one never made', async () => {
      const { http, password, handedOver, answers, ann } = await ready();
      const session = await handedOver();
      const person = ann();
      await navidromeApi.removeForGood(http, password, person);
      expect(await answers(session)).toBe(401);
      await navidromeApi.removeForGood(http, password, person);
      expect(await navidromeApi.disable(http, password, person)).toBeUndefined();
      const never = { sub: 'never', email: 'never@example.com', password: 'never-made' };
      await navidromeApi.removeForGood(http, password, never);
      expect(await navidromeApi.endSessions(http, password, never)).toBeUndefined();
    });

    it('is not reported as out when Koala is no longer Navidrome\'s administrator, but says why', async () => {
      const { http, handedOver, ann } = await ready();
      await handedOver();
      await expect(navidromeApi.endSessions(http, 'changed-inside', ann())).rejects.toThrow('Navidrome no longer takes the password of the administrator "koala" that Koala made');
    });
  });
}
