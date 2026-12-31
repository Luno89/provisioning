import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hiddenByPerson, hiddenPlaces, reachSaid, writablePlaces, type HomeAsked } from './home-reach.js';

let base: string;
let home: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'home-reach-')));
  home = path.join(base, 'home');
  await mkdir(home);
});
afterEach(async () => { await rm(base, { recursive: true, force: true }); });

const at = (...names: string[]): string => path.join(home, ...names);
const folders = async (...names: string[]): Promise<void> => { for (const name of names) await mkdir(path.resolve(home, name), { recursive: true }); };
const asked = (over: Partial<HomeAsked> = {}): HomeAsked => ({ home, env: { PATH: '/usr/bin' }, hides: [], ...over });
const hidden = (over: Partial<HomeAsked> = {}): string[] => hiddenPlaces(asked(over)).map((place) => place.at);

describe('what of a home is hidden from what runs for an agent', () => {
  it('is every place known to hold secrets, every agent\'s sign-in folder, Koala\'s own folders and what the person named', () => {
    const places = hidden({ hides: ['~/Private', '/data/clients', 'relative'] });
    for (const one of [at('.ssh'), at('.aws'), at('.claude'), at('.claude.json'), at('.codex'), at('.gemini'), at('.antigravity'), at('.config/goose'), at('.config/github-copilot'), at('.config/koala'), at('.local/share/koala'), at('Private'), '/data/clients', at('relative')]) expect(places, one).toContain(one);
  });

  it('follows an agent\'s sign-in folder and Koala\'s own to where they were moved', () => {
    const places = hidden({ env: { CLAUDE_CONFIG_DIR: '/data/claude', CODEX_HOME: '/data/codex', XDG_CONFIG_HOME: '/data/config', XDG_DATA_HOME: '/data/share', KOALA_MACHINE_CONFIG: '/data/machine/machine.json' } });
    const moved = ['/data/claude', at('.claude'), '/data/codex', '/data/config/goose', '/data/config/koala', '/data/share/koala', '/data/machine/machine.json', '/data/machine/metrics-client.json'];
    for (const one of moved) expect(places, one).toContain(one);
  });

  it('is also where a hidden folder, or a file in it, really is when it is a link', async () => {
    await folders('dotfiles/ssh', 'dotfiles/aws', '.aws', '.kube', 'other');
    await symlink(at('dotfiles/ssh'), at('.ssh'));
    await symlink('../dotfiles/aws/credentials', at('.aws/credentials'));
    await symlink(home, at('.kube/everything'));
    const places = hidden();
    expect(places).toContain(at('dotfiles/ssh'));
    expect(places).toContain(at('dotfiles/aws/credentials'));
    expect(places).not.toContain(home);
    expect(places).not.toContain(at('other'));
  });

  it('is named within the home as the person writes it, when the home itself is a link', async () => {
    const linked = path.join(base, 'linked');
    await symlink(home, linked);
    await folders('dotfiles/ssh');
    await symlink(at('dotfiles/ssh'), at('.ssh'));
    expect(hiddenPlaces(asked({ home: linked })).map((place) => place.at)).toContain(path.join(linked, 'dotfiles/ssh'));
  });

  it('includes the environment files and password databases at its top, though not a folder of that name', async () => {
    await writeFile(at('.env'), '');
    await writeFile(at('Passwords.kdbx'), '');
    await folders('.env.d', 'project');
    await writeFile(at('project/.env'), '');
    const places = hidden();
    expect(places).toEqual(expect.arrayContaining([at('.env'), at('Passwords.kdbx')]));
    expect(places).not.toContain(at('.env.d'));
    expect(places).not.toContain(at('project/.env'));
  });

  it('shows nothing of the SSH folder once the person hides it themselves', () => {
    expect(hiddenPlaces(asked()).find((place) => place.at === at('.ssh'))?.shows).not.toEqual([]);
    expect(hiddenPlaces(asked({ hides: ['~/.ssh'] })).filter((place) => place.at === at('.ssh'))).toEqual([{ at: at('.ssh'), shows: [] }]);
  });
});

describe('what of a home may be written beside the workspace', () => {
  it('is each build cache that is there, and none is made', async () => {
    await folders('.npm', '.cargo/registry', '.cache/uv');
    await writeFile(at('.ccache'), 'a file');
    expect(writablePlaces(asked()).sort()).toEqual([at('.cache/uv'), at('.cargo/registry'), at('.npm')].sort());
  });

  it('follows a cache to where the person moved it, by a setting or a link', async () => {
    await folders('../big/npm', '../big/pip', '.npm', '.cache');
    await symlink(path.join(base, 'big/pip'), at('.cache/pip'));
    expect(writablePlaces(asked({ env: { npm_config_cache: path.join(base, 'big/npm') } })).sort()).toEqual([path.join(base, 'big/npm'), at('.cache/pip')].sort());
  });

  it('is never a folder that holds more than a cache: the home, a program on the PATH, a startup file or anything hidden', async () => {
    await folders('wide/bin', 'wide/.aws', 'tools/bin', 'cfg/fish', '.cache/uv');
    await writeFile(at('.bashrc'), '');
    const cache = (npm_config_cache: string, env: Record<string, string> = {}): string[] => writablePlaces(asked({ env: { PATH: '/usr/bin', npm_config_cache, ...env } })).filter((one) => one !== at('.cache/uv'));
    expect(cache(at('wide'))).toEqual([at('wide')]);
    expect(cache(home)).toEqual([]);
    expect(cache(base)).toEqual([]);
    expect(cache('/etc')).toEqual([]);
    expect(cache(at('tools'), { PATH: `/usr/bin:${at('tools/bin')}` })).toEqual([]);
    expect(cache(at('tools'), { PATH: `/usr/bin:${at('tools/not-made-yet')}` })).toEqual([]);
    expect(cache(at('cfg'), { XDG_CONFIG_HOME: at('cfg') })).toEqual([]);
    expect(cache(at('wide'), { AWS_CONFIG_FILE: at('wide/.aws/config') })).toEqual([]);
    await symlink(home, at('looks-small'));
    expect(cache(at('looks-small'))).toEqual([]);
  });

  it('is never inside a folder that is hidden', async () => {
    await folders('.cache/uv', '.npm');
    expect(writablePlaces(asked({ hides: ['~/.cache'] }))).toEqual([at('.npm')]);
    expect(writablePlaces(asked({ hides: ['~'] }))).toEqual([]);
  });
});

describe('a folder the person hid', () => {
  it('holds what is in it, by any way that leads there, and not what is beside it', async () => {
    await folders('clients/acme', 'work');
    await symlink(at('clients'), at('work/link'));
    const hides = ['~/clients'];
    for (const one of ['clients', 'clients/acme', 'clients/not-there', 'work/link/acme']) expect(hiddenByPerson(at(one), { home, hides }), one).toBe(at('clients'));
    expect(hiddenByPerson(at('work'), { home, hides })).toBeUndefined();
    expect(hiddenByPerson(at('clients-old'), { home, hides })).toBeUndefined();
  });

  it('holds nothing of the work when it is the whole home, which leaves only the work itself to reach', () => {
    expect(hiddenByPerson(at('koala/shop'), { home, hides: ['~'] })).toBeUndefined();
    expect(hiddenByPerson(at('koala/shop'), { home, hides: [base] })).toBeUndefined();
  });
});

describe('what a machine says of its home\'s reach', () => {
  it('names what is there now, as the person would write it, what of it still shows, and everything the person hid', async () => {
    await folders('.ssh', '.aws', '.npm', 'clients');
    await writeFile(at('.env.local'), '');
    expect(reachSaid(asked({ hides: ['~/clients', '~/not-there', '/data/x'] }))).toEqual({
      hidden: ['/data/x', '~/.aws', '~/.env.local', '~/.ssh, except known_hosts, allowed_signers and *.pub', '~/clients', '~/not-there'],
      writable: ['~/.npm'],
    });
  });
});
