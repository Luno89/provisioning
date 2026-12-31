import { beforeEach, describe, expect, it } from 'vitest';
import { CLI_ROOT, jsonOf } from '@koala/engine-core/testing/cli-root';
import { koalaResourceOf } from '@koala/engine-core/root-client';
import { loadCliConfig, saveCliConfig } from './cli-config.js';
import { STOPPED } from './run.js';
import { SignInStopped } from './stopping.js';
import { koalaWorld, NOW, onOwn as at, OWN, SHOP, SIGN_IN } from './testing/koala-world.js';

const world = koalaWorld();
const { answers, bearers, down, koala, refreshed, said, warned } = world;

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
    await saveCliConfig(world.folder, SIGN_IN);
    expect(await koala(...argv)).toBe(2);
    expect(warned.join('\n')).toContain(unknown);
    expect([said, bearers]).toEqual([[], []]);
  });

  it('shows a name as one line that cannot move the cursor or pass for another line, whoever named it, and leaves it whole in JSON', async () => {
    const name = 'Shop\u001b[2J\r\nadmin  running\u009b1m';
    await saveCliConfig(world.folder, SIGN_IN);
    answers[at('/projects')] = [{ id: 'p1', name, status: 'running', reason: '', can: ['see'] }];
    expect(await koala('projects', 'list')).toBe(0);
    expect(said).toEqual(['p1  Shop [2J admin  running 1m  running']);
    said.length = 0;
    expect(await koala('projects', 'list', '--json')).toBe(0);
    expect(JSON.parse(said.join('\n'))).toMatchObject([{ name }]);
  });

  it.each([[['--koala=https://bob.koala.test']], [['--koala', 'bob.koala.test']]])('takes a flag\'s value either way: %j', async (flag) => {
    await saveCliConfig(world.folder, SIGN_IN);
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
    world.heard = (line) => { if (line.startsWith('Waiting for you')) world.stop.abort(new SignInStopped()); };
    expect(await koala('login', '--root', CLI_ROOT, '--device')).toBe(STOPPED);
    expect(warned).toEqual(['you stopped the sign-in, so this computer is not signed in']);
    expect(await loadCliConfig(world.folder)).toBeUndefined();
    expect(world.root.asked.map(({ path }) => path)).toEqual(['/oidc/device/auth']);
  });

  it('ends when the person stops it while root takes the question and never answers', async () => {
    world.silent = () => world.stop.abort(new SignInStopped());
    expect(await koala('login', '--root', CLI_ROOT, '--device')).toBe(STOPPED);
    expect(warned).toEqual(['you stopped the sign-in, so this computer is not signed in']);
  });

  it('says there was nothing to sign out of when there was nothing', async () => {
    expect(await koala('logout')).toBe(0);
    expect(said).toEqual(['You were not signed in.']);
  });

  it('ends the sign-in at root and forgets it here', async () => {
    await saveCliConfig(world.folder, SIGN_IN);
    expect(await koala('logout')).toBe(0);
    expect(world.root.asked.at(-1)).toMatchObject({ path: '/oidc/token/revocation' });
    expect(world.root.asked.at(-1)!.form.get('token')).toBe('rt');
    expect(said).toEqual([`Signed out ada@example.com: ${CLI_ROOT} has ended this sign-in.`]);
    expect(await loadCliConfig(world.folder)).toBeUndefined();
  });

  it('says the sign-in is still live, and keeps it to try again, when root cannot be reached', async () => {
    await saveCliConfig(world.folder, SIGN_IN);
    down.add(CLI_ROOT);
    expect(await koala('logout')).toBe(1);
    expect(said).toEqual([]);
    expect(warned.join('\n')).toMatch(/cannot be reached.*you are still signed in.*run koala logout again.*sign out everywhere/is);
    expect(await loadCliConfig(world.folder)).toEqual(SIGN_IN);
  });

  it('refuses every command that needs a sign-in when there is none, saying how to get one', async () => {
    for (const argv of [['whoami'], ['use'], ['machines'], ['status'], ...['apps', 'models', 'procedures', 'runs', 'projects', 'files', 'chat'].map((group) => [group, 'list'])]) expect(await koala(...argv)).toBe(1);
    expect([...new Set(warned)]).toEqual(['you are not signed in; run koala login']);
  });
});

describe('the sign-in kept fresh', () => {
  const RAN_OUT = { ...SIGN_IN, expiresAtMs: NOW };
  const refreshes = (): number => world.root.asked.filter(({ form }) => form.get('grant_type') === 'refresh_token').length;

  it('is renewed once when it ran out, however many commands find that at once, as its renewal works only once', async () => {
    await saveCliConfig(world.folder, RAN_OUT);
    expect(await Promise.all([koala('use'), koala('whoami'), koala('use')])).toEqual([0, 0, 0]);
    expect(refreshes()).toBe(1);
    expect(await loadCliConfig(world.folder)).toMatchObject({ accessToken: 'at-2', refreshToken: 'rt-2', person: SIGN_IN.person });
    expect(new Set(bearers.map(({ token }) => token))).toEqual(new Set(['Bearer at-2']));
  });

  it('says it ended at root when root ended it', async () => {
    await saveCliConfig(world.folder, RAN_OUT);
    refreshed.ended = true;
    expect(await koala('use')).toBe(1);
    expect(warned).toEqual(['this sign-in has ended at root; run koala login again']);
  });

  it('is never taken over by someone else\'s', async () => {
    await saveCliConfig(world.folder, RAN_OUT);
    refreshed.person = 'eve';
    expect(await koala('use')).toBe(1);
    expect(warned.join()).toContain('answered for someone else');
    expect(await loadCliConfig(world.folder)).toEqual(RAN_OUT);
  });
});

describe('which Koala the commands act on', () => {
  beforeEach(() => saveCliConfig(world.folder, SIGN_IN));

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
    said.length = 0;
    await koala('use');
    expect(said[1]).toMatch(/^\* https:\/\/bob\.koala\.test/);
  });

  it('is never one that is not theirs or shared with them', async () => {
    expect(await koala('use', 'https://eve.koala.test')).toBe(1);
    expect(warned.join()).toBe('no Koala at https://eve.koala.test is yours or shared with you; koala use lists the ones that are');
    expect((await loadCliConfig(world.folder))?.koalaId).toBeUndefined();
  });

  it('is said to be gone when the one they chose is no longer shared, never swapped for another', async () => {
    await saveCliConfig(world.folder, { ...SIGN_IN, koalaId: 'inst-gone' });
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
  beforeEach(() => saveCliConfig(world.folder, SIGN_IN));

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
    said.length = 0;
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
  beforeEach(async () => {
    await saveCliConfig(world.folder, SIGN_IN);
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
