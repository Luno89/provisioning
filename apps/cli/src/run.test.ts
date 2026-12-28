import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ignore } from '@koala/engine-core/failures';
import { scratchFolder } from '@koala/engine-core/files';
import { CLI_ROOT, fakeCliRoot, jsonOf, rootDown, signInWith, type FakeCliRoot } from '@koala/engine-core/testing/cli-root';
import { koalaResourceOf, TOKEN_EXCHANGE } from '@koala/engine-core/root-client';
import { loadCliConfig, saveCliConfig, type CliConfig } from './cli-config.js';
import { run, STOPPED } from './run.js';
import { SignInStopped } from './stopping.js';

const NOW = 1_000_000;
const OWN = { id: 'inst-ada', url: 'https://ada.koala.test' };
const SIGN_IN: CliConfig = { rootUrl: CLI_ROOT, accessToken: 'at', refreshToken: 'rt', expiresAtMs: NOW + 1_200_000, person: { id: 'ada', email: 'ada@example.com' } };
const SHOP = { instanceId: 'inst-bob', projectId: 'p1', name: 'Shop', ownerEmail: 'bob@example.com', open: true, koalaAddress: 'https://bob.koala.test' };

type Answers = Record<string, unknown>;

let folder: string;
let root: FakeCliRoot;
let answers: Answers;
let refreshed: { person: string; ended: boolean };
let down: Set<string>;
let bearers: Array<{ at: string; token: string }>;
let said: string[];
let warned: string[];
let stop: AbortController;
let heard: (line: string) => void;
let silent: (() => void) | undefined;

const reach: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (silent) {
    silent();
    return new Promise(() => undefined);
  }
  if (down.has(url.origin)) return rootDown(input);
  if (!url.pathname.startsWith('/api/')) return root.reach(input, init);
  bearers.push({ at: `${url.origin}${url.pathname}`, token: new Headers(init?.headers).get('authorization') ?? 'none' });
  const answer = answers[`${url.origin}${url.pathname}`];
  if (answer instanceof Response) return answer;
  return answer === undefined ? jsonOf(404, { error: 'no such page' }) : jsonOf(200, answer);
};

let last: Promise<unknown>;
const alone = <T>(_lock: string, work: () => Promise<T>): Promise<T> => {
  const mine = last.then(work);
  last = mine.catch(ignore('the command whose turn it was says how it failed; the next one only waits for it'));
  return mine;
};

const koala = (...argv: string[]): Promise<number> => run(argv, {
  folder, reach, alone, now: () => NOW, warn: (line) => warned.push(line), openBrowser: async () => { throw new Error('there is no browser here'); },
  say: (line) => {
    said.push(line);
    heard(line);
  },
  stoppable: (work) => work(stop.signal),
});

beforeEach(async () => {
  folder = scratchFolder('koala-cli');
  refreshed = { person: 'ada', ended: false };
  root = await fakeCliRoot(async (form, idToken) => {
    if (form.get('grant_type') === TOKEN_EXCHANGE) return jsonOf(200, { access_token: `to ${form.get('resource')}`, token_type: 'Bearer', issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', expires_in: 300 });
    if (refreshed.ended) return jsonOf(400, { error: 'invalid_grant', error_description: 'grant request is invalid' });
    return signInWith(await idToken({ sub: refreshed.person, email: `${refreshed.person}@example.com` }), { access: 'at-2', refresh: 'rt-2' });
  });
  answers = {
    [`${CLI_ROOT}/api/instances/mine`]: { instance: { ...OWN, status: 'ready', watch: { notifyWhenUnreachable: true } }, can: [] },
    [`${CLI_ROOT}/api/people/projects`]: { projects: [SHOP, { ...SHOP, projectId: 'p2', name: 'Blog' }], apps: [] },
  };
  down = new Set();
  [bearers, said, warned] = [[], [], []];
  [stop, heard, silent] = [new AbortController(), () => undefined, undefined];
  last = Promise.resolve();
});
afterEach(() => { rmSync(folder, { recursive: true, force: true }); });

describe('what koala takes on its command line', () => {
  it.each([[[]], [['help']], [['--help']], [['login', '--help']]])('shows how it is used when asked with %j', async (argv) => {
    expect(await koala(...argv)).toBe(0);
    expect(said.join('\n')).toContain('koala login');
    expect(warned).toEqual([]);
  });

  it.each([
    [['frobnicate'], 'there is no koala frobnicate'],
    [['status', '--at=https://x.test'], '--at'],
    [['login', '--devcie'], '--devcie'],
    [['status', '--koala'], '--koala'],
    [['whoami', 'please'], 'please'],
    [['apps'], 'koala apps list'],
  ])('refuses %j rather than guess, saying what it did not know', async (argv, unknown) => {
    await saveCliConfig(folder, SIGN_IN);
    expect(await koala(...argv)).toBe(2);
    expect(warned.join('\n')).toContain(unknown);
    expect([said, bearers]).toEqual([[], []]);
  });

  it.each([[['--koala=https://bob.koala.test']], [['--koala', 'bob.koala.test']]])('takes a flag\'s value either way: %j', async (flag) => {
    await saveCliConfig(folder, SIGN_IN);
    answers['https://bob.koala.test/api/auth/me'] = { id: 'ada', email: 'ada@example.com', projects: [{ id: 'p1', role: 'collaborator' }] };
    expect([await koala('status', ...flag), warned]).toEqual([0, []]);
    expect(bearers.at(-1)?.at).toBe('https://bob.koala.test/api/auth/me');
  });
});

describe('signing in and out', () => {
  it('asks for root\'s address when it has none, and refuses one that is no address', async () => {
    expect(await koala('login')).toBe(1);
    expect(warned.join('\n')).toContain('koala login --root https://');
    expect(await koala('login', '--root', 'not an address')).toBe(1);
    expect(warned.at(-1)).toContain('not an address');
  });

  it('ends when the person stops it while it waits for a code to be allowed', async () => {
    heard = (line) => { if (line.startsWith('Waiting for you')) stop.abort(new SignInStopped()); };
    expect(await koala('login', '--root', CLI_ROOT, '--device')).toBe(STOPPED);
    expect(warned).toEqual(['you stopped the sign-in, so this computer is not signed in']);
    expect(await loadCliConfig(folder)).toBeUndefined();
    expect(root.asked.map(({ path }) => path)).toEqual(['/oidc/device/auth']);
  });

  it('ends when the person stops it while root takes the question and never answers', async () => {
    silent = () => stop.abort(new SignInStopped());
    expect(await koala('login', '--root', CLI_ROOT, '--device')).toBe(STOPPED);
    expect(warned).toEqual(['you stopped the sign-in, so this computer is not signed in']);
  });

  it('says there was nothing to sign out of when there was nothing', async () => {
    expect(await koala('logout')).toBe(0);
    expect(said).toEqual(['You were not signed in.']);
  });

  it('ends the sign-in at root and forgets it here', async () => {
    await saveCliConfig(folder, SIGN_IN);
    expect(await koala('logout')).toBe(0);
    expect(root.asked.at(-1)).toMatchObject({ path: '/oidc/token/revocation' });
    expect(root.asked.at(-1)!.form.get('token')).toBe('rt');
    expect(said).toEqual([`Signed out ada@example.com: ${CLI_ROOT} has ended this sign-in.`]);
    expect(await loadCliConfig(folder)).toBeUndefined();
  });

  it('says the sign-in is still live, and keeps it to try again, when root cannot be reached', async () => {
    await saveCliConfig(folder, SIGN_IN);
    down.add(CLI_ROOT);
    expect(await koala('logout')).toBe(1);
    expect(said).toEqual([]);
    expect(warned.join('\n')).toMatch(/cannot be reached.*you are still signed in.*run koala logout again.*sign out everywhere/is);
    expect(await loadCliConfig(folder)).toEqual(SIGN_IN);
  });

  it('refuses every command that needs a sign-in when there is none, saying how to get one', async () => {
    for (const argv of [['whoami'], ['use'], ['machines'], ['status'], ['apps', 'list'], ['models', 'list']]) expect(await koala(...argv)).toBe(1);
    expect([...new Set(warned)]).toEqual(['you are not signed in; run koala login']);
  });
});

describe('the sign-in kept fresh', () => {
  const RAN_OUT = { ...SIGN_IN, expiresAtMs: NOW };
  const refreshes = (): number => root.asked.filter(({ form }) => form.get('grant_type') === 'refresh_token').length;

  it('is renewed once when it ran out, however many commands find that at once, as its renewal works only once', async () => {
    await saveCliConfig(folder, RAN_OUT);
    expect(await Promise.all([koala('use'), koala('whoami'), koala('use')])).toEqual([0, 0, 0]);
    expect(refreshes()).toBe(1);
    expect(await loadCliConfig(folder)).toMatchObject({ accessToken: 'at-2', refreshToken: 'rt-2', person: SIGN_IN.person });
    expect(new Set(bearers.map(({ token }) => token))).toEqual(new Set(['Bearer at-2']));
  });

  it('says it ended at root when root ended it', async () => {
    await saveCliConfig(folder, RAN_OUT);
    refreshed.ended = true;
    expect(await koala('use')).toBe(1);
    expect(warned).toEqual(['this sign-in has ended at root; run koala login again']);
  });

  it('is never taken over by someone else\'s', async () => {
    await saveCliConfig(folder, RAN_OUT);
    refreshed.person = 'eve';
    expect(await koala('use')).toBe(1);
    expect(warned.join()).toContain('answered for someone else');
    expect(await loadCliConfig(folder)).toEqual(RAN_OUT);
  });
});

describe('which Koala the commands act on', () => {
  beforeEach(() => saveCliConfig(folder, SIGN_IN));

  it('is the person\'s own until they choose, and koala use lists every one they reach', async () => {
    expect(await koala('use')).toBe(0);
    expect(said).toEqual([
      '* https://ada.koala.test  yours',
      '  https://bob.koala.test  shared by bob@example.com: Shop, Blog',
    ]);
  });

  it('is the one they chose by its address, for every command after', async () => {
    expect(await koala('use', 'bob.koala.test')).toBe(0);
    expect(said).toEqual(['koala now acts on https://bob.koala.test']);
    said = [];
    await koala('use');
    expect(said[1]).toMatch(/^\* https:\/\/bob\.koala\.test/);
  });

  it('is never one that is not theirs or shared with them', async () => {
    expect(await koala('use', 'https://eve.koala.test')).toBe(1);
    expect(warned.join()).toBe('no Koala at https://eve.koala.test is yours or shared with you; koala use lists the ones that are');
    expect((await loadCliConfig(folder))?.koalaId).toBeUndefined();
  });

  it('is said to be gone when the one they chose is no longer shared, never swapped for another', async () => {
    await saveCliConfig(folder, { ...SIGN_IN, koalaId: 'inst-gone' });
    expect(await koala('status')).toBe(1);
    expect(warned.join()).toContain('the Koala you chose is no longer yours or shared with you');
  });

  it('is asked for when they have none of their own', async () => {
    answers[`${CLI_ROOT}/api/instances/mine`] = { instance: null, can: [] };
    expect(await koala('status')).toBe(1);
    expect(warned.join()).toContain('you have no Koala of your own; choose one shared with you with koala use');
  });

  it('is shown as off since when, and as not set up yet, when that is how it is', async () => {
    answers[`${CLI_ROOT}/api/instances/mine`] = { instance: { id: 'inst-ada', status: 'installing', detail: 'waiting for your machine', watch: { notifyWhenUnreachable: true } }, can: [] };
    answers[`${CLI_ROOT}/api/people/projects`] = { projects: [{ ...SHOP, open: false, offlineSince: '2026-12-18T09:00:00.000Z' }], apps: [] };
    expect(await koala('use')).toBe(0);
    expect(said).toEqual([
      '* no address yet  yours, not set up yet: waiting for your machine',
      '  https://bob.koala.test  shared by bob@example.com: Shop, offline since 2026-12-18T09:00:00.000Z',
    ]);
  });
});

describe('what koala tells a person from root', () => {
  beforeEach(() => saveCliConfig(folder, SIGN_IN));

  it('says who is signed in, where, and what they reach', async () => {
    expect(await koala('whoami')).toBe(0);
    expect(said).toEqual(['ada@example.com, signed in at https://root.test', '* https://ada.koala.test  yours', '  https://bob.koala.test  shared by bob@example.com: Shop, Blog']);
  });

  it('gives the same as JSON for a script, with no token in it', async () => {
    expect(await koala('whoami', '--json')).toBe(0);
    expect(JSON.parse(said.join('\n'))).toMatchObject({ person: { id: 'ada', email: 'ada@example.com' }, rootUrl: CLI_ROOT, koalas: [{ id: 'inst-ada', yours: true }, { id: 'inst-bob', projects: ['Shop', 'Blog'] }] });
    expect(said.join()).not.toMatch(/"at"|"rt"/);
  });

  it('lists the person\'s machines, and says when there are none', async () => {
    answers[`${CLI_ROOT}/api/my-machines`] = { machines: [
      { id: 'm1', name: 'tower', os: 'Fedora 44', online: true, holdsKoala: true, lastSeenAt: '2026-12-27T00:00:00.000Z' },
      { id: 'm2', name: 'laptop', online: false, holdsKoala: false },
      { id: 'm3', name: 'den', os: 'Debian 13', online: false, holdsKoala: false, lastSeenAt: '2026-12-20T00:00:00.000Z' },
    ], joins: [], koala: null };
    expect(await koala('machines')).toBe(0);
    expect(said).toEqual(['tower  Fedora 44  online, your Koala runs here', 'laptop  has not said what it runs  offline, never seen', 'den  Debian 13  offline since 2026-12-20T00:00:00.000Z']);
    said = [];
    answers[`${CLI_ROOT}/api/my-machines`] = { machines: [], joins: [], koala: null };
    await koala('machines');
    expect(said).toEqual(['You have no machines yet; add one at https://root.test']);
  });

  it('gives root\'s own words when root refuses, and says so when root cannot be reached', async () => {
    answers[`${CLI_ROOT}/api/my-machines`] = jsonOf(401, { error: 'this sign-in of the CLI has ended at root; run koala login again' });
    expect(await koala('machines')).toBe(1);
    expect(warned).toEqual(['root refused: this sign-in of the CLI has ended at root; run koala login again']);
    down.add(CLI_ROOT);
    expect(await koala('machines')).toBe(1);
    expect(warned.at(-1)).toContain('root at https://root.test cannot be reached');
  });
});

describe('what koala tells a person from their Koala', () => {
  const at = (path: string): string => `${OWN.url}/api${path}`;
  beforeEach(async () => {
    await saveCliConfig(folder, SIGN_IN);
    Object.assign(answers, {
      [at('/auth/me')]: { id: 'ada', email: 'ada@example.com', projects: [] },
      [at('/deployments')]: [
        { id: 'd1', name: 'chat', appType: 'tabbyapi', status: 'running', localExposureUrl: 'https://chat.ada.test', appAdminPassword: 'hunter2' },
        { id: 'd2', name: 'shop', appType: 'odoo', status: 'failed', failure: 'its image could not be pulled' },
      ],
      [at('/models')]: [{ id: 'dep:d1', name: 'chat', model: 'qwen-27b', source: 'deployment' }, { id: 'e1', name: 'far', model: 'big', source: 'endpoint', chatProblem: 'it calls no tools' }],
      [at('/models/default')]: { defaultModelId: 'dep:d1', globalModelOverride: false },
    });
  });

  it('asks the Koala with a token root made for that Koala alone', async () => {
    expect(await koala('apps', 'list')).toBe(0);
    expect(bearers.at(-1)).toEqual({ at: at('/deployments'), token: `Bearer to ${koalaResourceOf('inst-ada')}` });
  });

  it('lists its apps with how each is, where it opens, and never a password', async () => {
    await koala('apps', 'list');
    expect(said).toEqual(['chat  tabbyapi  running  https://chat.ada.test', 'shop  odoo  failed: its image could not be pulled']);
    said = [];
    await koala('apps', 'list', '--json');
    expect(said.join()).not.toContain('hunter2');
    expect(JSON.parse(said.join('\n'))).toMatchObject([{ id: 'd1', name: 'chat', status: 'running' }, { id: 'd2', failure: 'its image could not be pulled' }]);
  });

  it('lists its models, the default marked, with why one cannot chat', async () => {
    expect(await koala('models', 'list')).toBe(0);
    expect(said).toEqual(['* chat  qwen-27b', '  far  big  cannot chat: it calls no tools']);
  });

  it('sums it up with status', async () => {
    expect(await koala('status')).toBe(0);
    expect(said).toEqual(['https://ada.koala.test  yours', 'signed in there as ada@example.com', 'apps: 2 (1 running, 1 failed)', 'models: 2, chat by default']);
  });

  it('shows a collaborator what they are on there, and does not ask for what is only its owner\'s', async () => {
    answers['https://bob.koala.test/api/auth/me'] = { id: 'ada', email: 'ada@example.com', projects: [{ id: 'p1', role: 'collaborator' }] };
    expect(await koala('status', '--koala', 'bob.koala.test')).toBe(0);
    expect(said).toEqual(['https://bob.koala.test  shared by bob@example.com: Shop, Blog', 'signed in there as ada@example.com']);
    expect(bearers.filter(({ at: asked }) => asked.startsWith('https://bob')).map(({ at: asked }) => asked)).toEqual(['https://bob.koala.test/api/auth/me']);
  });

  it('tells a Koala that is off from a root that is off, and a refusal from both', async () => {
    down.add(OWN.url);
    expect(await koala('apps', 'list')).toBe(1);
    expect(warned.at(-1)).toContain('the Koala at https://ada.koala.test cannot be reached');
    down.clear();
    answers[at('/deployments')] = jsonOf(502, {});
    expect(await koala('apps', 'list')).toBe(1);
    expect(warned.at(-1)).toContain('the Koala at https://ada.koala.test cannot be reached');
    answers[at('/deployments')] = jsonOf(403, { error: 'only its owner sees this' });
    expect(await koala('apps', 'list')).toBe(1);
    expect(warned.at(-1)).toBe('the Koala at https://ada.koala.test refused: only its owner sees this');
  });
});
