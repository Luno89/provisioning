import type { SessionData } from 'express-session';
import { describe, expect, it } from 'vitest';
import { emptiedEachTime } from '../lib/test-database.js';
import type { BrowserPerson, PersonThroughRoot } from '../lib/browser-session.js';
import type { Claim } from '../lib/permissions.js';
import { BrowserSessions } from './BrowserSessions.js';

const fresh = await emptiedEachTime();

const ON_P1: Claim[] = [{ role: 'person' }, { role: 'collaborator', project: 'p1' }];
const ON_BOTH: Claim[] = [...ON_P1, { role: 'collaborator', project: 'p2' }];

const personOf = (sub: string, refresh: string): BrowserPerson => ({
  sub, email: `${sub}@example.com`, claims: ON_P1, sessionAt: 1_000, accessExp: Date.now() + 20 * 60_000, rootSid: `root-${refresh}`,
  tokens: { access: `access-${refresh}`, refresh, id: `id-${refresh}` },
});

const sessionOf = (person: BrowserPerson): SessionData => ({
  cookie: { originalMaxAge: 60_000, expires: new Date(Date.now() + 60_000), httpOnly: true, path: '/' },
  person,
  signedInFrom: { device: 'Firefox on Linux', at: 1_000 },
} as SessionData);

const root = (answers: Record<string, 'kept' | 'ended'>, asked: string[]): Pick<PersonThroughRoot, 'renew'> => ({
  renew: async (person) => {
    asked.push(person.tokens.refresh);
    const answer = answers[person.tokens.refresh];
    if (answer) return answer;
    return { ...person, claims: ON_BOTH, accessExp: person.accessExp + 1, tokens: { ...person.tokens, refresh: `${person.tokens.refresh}-next` } };
  },
});

async function koala() {
  const db = await fresh();
  const store = db.platform.browserSessions();
  const put = (sid: string, session: SessionData) => new Promise<void>((done, failed) => { store.set(sid, session, (err) => (err ? failed(err as Error) : done())); });
  const read = (sid: string) => new Promise<SessionData | null | undefined>((done, failed) => { store.get(sid, (err, held) => (err ? failed(err as Error) : done(held))); });
  const sessions = new BrowserSessions({ store: db.platform, secret: 'renewing-sessions-key', securedFor: () => false });
  const renewed: Array<{ sid: string; claims: Claim[] }> = [];
  const ended: string[] = [];
  sessions.onRenewed((sid, person) => { renewed.push({ sid, claims: person.claims }); });
  sessions.onEnd((sid) => { ended.push(sid); });
  const admitted: Array<{ sub: string; claims: Claim[] }> = [];
  sessions.onAdmitted(async (person) => { admitted.push({ sub: person.sub, claims: person.claims }); });
  return { sessions, put, read, renewed, ended, admitted, store: db.platform };
}

describe('renewing the sessions a person holds here when root says their access changed', () => {
  it('renews each of their sessions through root now, keeps each as the same session with the claims root gave, tells whoever follows it, and admits them again', async () => {
    const { sessions, put, read, renewed, admitted } = await koala();
    await put('bo-laptop', sessionOf(personOf('bo', 'r1')));
    await put('bo-phone', sessionOf(personOf('bo', 'r2')));
    await put('cy-laptop', sessionOf(personOf('cy', 'r3')));
    const asked: string[] = [];

    expect(await sessions.renewOf('bo', root({}, asked))).toEqual({ renewed: ['bo-laptop', 'bo-phone'].sort(), ended: [], kept: [] });

    expect(asked.sort()).toEqual(['r1', 'r2']);
    const laptop = await read('bo-laptop');
    expect(laptop?.person).toMatchObject({ sub: 'bo', claims: ON_BOTH, sessionAt: 1_000, rootSid: 'root-r1', tokens: { refresh: 'r1-next' } });
    expect(laptop?.signedInFrom).toEqual({ device: 'Firefox on Linux', at: 1_000 });
    expect((await read('bo-phone'))?.person?.claims).toEqual(ON_BOTH);
    expect((await read('cy-laptop'))?.person).toMatchObject({ claims: ON_P1, tokens: { refresh: 'r3' } });
    expect(renewed.sort((a, b) => a.sid.localeCompare(b.sid))).toEqual([{ sid: 'bo-laptop', claims: ON_BOTH }, { sid: 'bo-phone', claims: ON_BOTH }]);
    expect(admitted).toEqual([{ sub: 'bo', claims: ON_BOTH }, { sub: 'bo', claims: ON_BOTH }]);
  });

  it('ends a session root refuses to renew, keeps one on its last claims while root cannot answer, and renews nothing for someone holding no session here', async () => {
    const { sessions, put, read, renewed, ended } = await koala();
    await put('bo-laptop', sessionOf(personOf('bo', 'r1')));
    await put('bo-phone', sessionOf(personOf('bo', 'r2')));
    const asked: string[] = [];

    expect(await sessions.renewOf('bo', root({ r1: 'ended', r2: 'kept' }, asked))).toEqual({ renewed: [], ended: ['bo-laptop'], kept: ['bo-phone'] });

    expect(await read('bo-laptop')).toBeFalsy();
    expect(ended).toEqual(['bo-laptop']);
    expect((await read('bo-phone'))?.person).toMatchObject({ claims: ON_P1, tokens: { refresh: 'r2' } });
    expect(renewed).toEqual([]);
    expect(await sessions.renewOf('dee', root({}, asked))).toEqual({ renewed: [], ended: [], kept: [] });
    expect(asked.sort()).toEqual(['r1', 'r2']);
  });

  it('never spends a refresh token another process is renewing the session with, and reads what that process renewed', async () => {
    const { sessions, put, read, renewed, store } = await koala();
    await put('bo-laptop', sessionOf(personOf('bo', 'r1')));
    const asked: string[] = [];
    const held = (await read('bo-laptop'))!.person!;
    expect(await store.claimSessionRenewal('bo-laptop', 'r1', 'another process')).toBe(true);

    expect(await sessions.renewOf('bo', root({}, asked))).toEqual({ renewed: [], ended: [], kept: ['bo-laptop'] });
    expect(await sessions.fresh('bo-laptop', { ...held, accessExp: 0 }, { ...root({}, asked), due: () => true })).toBe('kept');
    expect(asked).toEqual([]);
    expect(renewed).toEqual([]);

    const theirs = { ...held, claims: ON_BOTH, tokens: { ...held.tokens, refresh: 'r1-theirs' } };
    await store.finishSessionRenewal('bo-laptop', 'another process', { kept: false, person: theirs });
    expect(await sessions.fresh('bo-laptop', { ...held, accessExp: 0 }, { ...root({}, asked), due: () => true })).toEqual(theirs);
    expect(asked).toEqual([]);
  });

  it('tells those following a session, and admits the person again, when a request renewed it into other claims, and nobody when the claims stayed the same', async () => {
    const { sessions, put, read, renewed, admitted } = await koala();
    await put('bo-laptop', sessionOf({ ...personOf('bo', 'r1'), claims: ON_BOTH }));
    await put('bo-phone', sessionOf(personOf('bo', 'r2')));
    const due = { ...root({}, []), due: () => true };

    await sessions.fresh('bo-laptop', (await read('bo-laptop'))!.person!, due);
    expect(renewed).toEqual([]);
    expect(admitted).toEqual([]);
    await sessions.fresh('bo-phone', (await read('bo-phone'))!.person!, due);
    expect(renewed).toEqual([{ sid: 'bo-phone', claims: ON_BOTH }]);
    expect(admitted).toEqual([{ sub: 'bo', claims: ON_BOTH }]);
  });

  it('asks root nothing for a session whose tokens are still good', async () => {
    const { sessions, put, read } = await koala();
    await put('bo-laptop', sessionOf(personOf('bo', 'r1')));
    const held = (await read('bo-laptop'))!.person!;
    const asked: string[] = [];
    expect(await sessions.fresh('bo-laptop', held, { ...root({}, asked), due: () => false })).toBe(held);
    expect(asked).toEqual([]);
  });
});
