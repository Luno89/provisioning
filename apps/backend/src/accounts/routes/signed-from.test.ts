import type { Request, Response } from 'express';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { rootAuthOver } from '../../platform/testing/root-auth.js';
import { openRoutesOf } from '../../open-routes.js';
import type { NewSecurityEvent } from '../lib/security-events.js';
import { heardSecurity } from '../testing/security.js';
import { signedFrom, signInsSeenFor } from './signed-from.js';

const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
const FROM = { address: '203.0.113.4', device: 'Firefox on Linux' };
const NOW = new Date('2026-12-29T14:00:00.000Z');

const requestWith = (cookie?: string) => ({ headers: { 'user-agent': FIREFOX, ...(cookie ? { cookie } : {}) }, ip: '203.0.113.4' }) as unknown as Request;

function set() {
  const db = memoryDatabase();
  const { auth } = rootAuthOver(db, { open: openRoutesOf('root') });
  const { recorded, security } = heardSecurity();
  const told: Array<{ person: string; written: number }> = [];
  const seen = signInsSeenFor({ auth, store: db.accounts, security, now: () => NOW, changed: (person) => { told.push({ person, written: recorded.length }); } });
  const signIn = async (accountId: string, cookie?: string, koala?: NewSecurityEvent['koala'], cli?: NewSecurityEvent['cli']) => {
    const res = mock<Response>();
    await seen.signedIn(requestWith(cookie), res, { accountId, koala, cli });
    const [name, value, options] = res.cookie.mock.calls[0] as unknown as [string, string, { maxAge: number; httpOnly: boolean }];
    return { cookie: `${name}=${value}`, value, options };
  };
  return { db, recorded, signIn, told };
}

describe('where a request came from', () => {
  it('is its address and a plain name for its browser, and says nothing it does not know', () => {
    expect(signedFrom(requestWith())).toEqual(FROM);
    expect(signedFrom({ headers: {}, ip: undefined } as unknown as Request)).toEqual({});
  });
});

describe('telling a browser an account has used from one it has not', () => {
  it('writes the first sign-in down without calling its browser new, and calls every other browser new once', async () => {
    const { recorded, signIn } = set();
    const laptop = await signIn('ann');
    expect(recorded).toEqual([{ ownerId: 'ann', kind: 'signed-in', ...FROM }]);
    await signIn('ann', laptop.cookie);
    expect(recorded.at(-1)).toEqual({ ownerId: 'ann', kind: 'signed-in', ...FROM });
    const phone = await signIn('ann');
    expect(recorded.at(-1)).toEqual({ ownerId: 'ann', kind: 'signed-in', newBrowser: true, ...FROM });
    await signIn('ann', phone.cookie);
    expect(recorded.at(-1)).not.toHaveProperty('newBrowser');
  });

  it('keeps one mark for a browser two people use, and tells each of them apart', async () => {
    const { recorded, signIn } = set();
    const shared = await signIn('ann');
    await signIn('bo');
    const again = await signIn('bo', shared.cookie);
    expect(again.value).toBe(shared.value);
    expect(recorded.at(-1)).toMatchObject({ ownerId: 'bo', newBrowser: true });
    await signIn('ann', shared.cookie);
    expect(recorded.at(-1)).not.toHaveProperty('newBrowser');
  });

  it('marks the browser for a year with something no page can read and the database cannot give away', async () => {
    const { db, signIn } = set();
    const { value, options } = await signIn('ann');
    expect(value).toMatch(/^[\w-]{43}$/);
    expect(options).toMatchObject({ httpOnly: true, maxAge: 365 * 24 * 60 * 60 * 1000 });
    expect(await db.accounts.browserSeen('ann', value)).toBe('new');
  });

  it('gives a browser that sends something Koala never made a mark of its own', async () => {
    const { signIn } = set();
    expect((await signIn('ann', 'browser=short')).value).toMatch(/^[\w-]{43}$/);
  });

  it('says which Koala was signed in to', async () => {
    const { recorded, signIn } = set();
    await signIn('ann', undefined, { instanceId: 'i1', ownerId: 'bo', app: 'Nextcloud' });
    expect(recorded[0]).toMatchObject({ koala: { instanceId: 'i1', ownerId: 'bo', app: 'Nextcloud' } });
  });

  it('says it was the CLI that was signed in, and tells the person\'s open pages once it is written down', async () => {
    const { recorded, signIn, told } = set();
    await signIn('ann', undefined, undefined, { signIn: 'grant-1', code: { askedFrom: '198.51.100.7' } });
    expect(recorded).toEqual([{ ownerId: 'ann', kind: 'signed-in', cli: { signIn: 'grant-1', code: { askedFrom: '198.51.100.7' } }, ...FROM }]);
    expect(told).toEqual([{ person: 'ann', written: 1 }]);
  });

  it('leaves the browser unmarked when the sign-in could not be written down, so the next one still alerts', async () => {
    const db = memoryDatabase();
    const { auth } = rootAuthOver(db, { open: openRoutesOf('root') });
    await db.accounts.rememberSeenBrowser('ann', 'laptop', 't');
    const told: string[] = [];
    const failing = signInsSeenFor({ auth, store: db.accounts, security: { record: async () => { throw new Error('no database'); } }, changed: (person) => { told.push(person); } });
    const res = mock<Response>();
    await expect(failing.signedIn(requestWith(), res, { accountId: 'ann' })).rejects.toThrow('no database');
    expect(res.cookie).not.toHaveBeenCalled();
    expect(told).toEqual([]);
    expect(await db.accounts.accountLeftovers('ann')).toEqual({ seenBrowsers: 1 });
  });
});
