import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProcessNotStarted, type Followed, type ProcessResult, type Starts } from '@koala/engine-core/processes';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { BWRAP, confinedOver, thisPlace, type Place } from './confinement.js';

let home: string;
let workspace: string;

beforeEach(async () => {
  home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'confinement-')));
  workspace = path.join(home, 'koala', 'shop');
  await mkdir(workspace, { recursive: true });
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

const place = (over: Partial<Place> = {}): Place => ({ home, env: { PATH: '/usr/bin:/bin' }, childrenOf: () => [], signal: () => undefined, ...over });

const ranArgs = async (reach: Partial<Parameters<ReturnType<typeof confinedOver>>[0]> = {}, env: Record<string, string> = {}) => {
  const processes = recordingProcesses(() => ({}));
  await confinedOver(processes, place({ env: { PATH: '/usr/bin:/bin', ...env } }))({ workspace, hides: [], ...reach }).run({ command: '/usr/bin/env', args: ['true'], cwd: reach.workspace ?? workspace, env: { KEPT: 'yes', XDG_RUNTIME_DIR: '/run/user/1', DBUS_SESSION_BUS_ADDRESS: 'unix:x' } });
  return processes.ran[0]!;
};

const pairs = (args: readonly string[], flag: string): string[] => args.flatMap((arg, at) => (arg === flag ? [args[at + 1]!] : []));

describe('a program started for an agent', () => {
  it('runs in bubblewrap in namespaces of its own, dying with Koala, with no capabilities, in its workspace', async () => {
    const { command, args, cwd } = await ranArgs();
    expect(command).toBe(BWRAP);
    expect(cwd).toBeUndefined();
    const options = args.slice(0, args.indexOf('--'));
    for (const flag of ['--unshare-user', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--unshare-cgroup-try', '--die-with-parent', '--new-session']) expect(options).toContain(flag);
    expect(options).not.toContain('--unshare-net');
    expect(pairs(options, '--cap-drop')).toEqual(['ALL']);
    expect(pairs(options, '--chdir')).toEqual([workspace]);
    expect(args.slice(args.indexOf('--'))).toEqual(['--', '/usr/bin/env', 'true']);
  });

  const inHome = async (...names: string[]): Promise<void> => {
    for (const name of names) {
      await mkdir(path.dirname(path.join(home, name)), { recursive: true });
      await (name.endsWith('/') ? mkdir(path.join(home, name), { recursive: true }) : writeFile(path.join(home, name), 'x'));
    }
  };
  const shown = (args: readonly string[]): string[] => pairs(args, '--ro-bind-try').filter((one) => one.startsWith(`${home}/`)).map((one) => path.relative(home, one)).sort();

  it('is given a /tmp and a home of its own first, then only its sign-in folder, the build caches that are there and its workspace to write in', async () => {
    await inHome('.claude/other/kept', '.npm/', '.cargo/registry/', '.cargo/config.toml');
    const { args } = await ranArgs({ keeps: [path.join(home, '.claude')], hides: [path.join(home, '.claude', 'other')] });
    expect(pairs(args, '--tmpfs').slice(0, 2)).toEqual(['/tmp', home]);
    expect(pairs(args, '--tmpfs').at(-1)).toBe(path.join(home, '.claude', 'other'));
    expect(pairs(args, '--bind')).toEqual([path.join(home, '.cargo/registry'), path.join(home, '.npm'), path.join(home, '.claude'), workspace]);
    expect(args.indexOf('--tmpfs')).toBeLessThan(args.indexOf('--bind'));
    expect(args.slice(args.indexOf('--') - 2, args.indexOf('--'))).toEqual(['--remount-ro', '/']);
  });

  it('is shown the rest of the home to read, piece by piece, so a listed place is absent whether it is there yet or not', async () => {
    await inHome('notes/todo.md', '.gitconfig', '.ssh/id_ed25519', '.ssh/id_ed25519.pub', '.ssh/known_hosts', '.config/gh/hosts.yml', '.config/mytool/settings.json', '.cargo/credentials.toml', '.cargo/bin/cargo', '.codex/auth.json', '.env');
    const { args } = await ranArgs();
    expect(shown(args)).toEqual(['.cargo/bin', '.config/mytool', '.gitconfig', '.ssh/id_ed25519.pub', '.ssh/known_hosts', 'koala', 'notes']);
    expect(args).not.toContain(path.join(home, '.config/gh'));
  });

  it('is shown a link as a link, so what it leads to is reached only where that may be reached', async () => {
    await inHome('dotfiles/ssh/id_ed25519', 'dotfiles/vimrc');
    await symlink('dotfiles/vimrc', path.join(home, '.vimrc'));
    await symlink(path.join(home, 'dotfiles/ssh'), path.join(home, '.ssh'));
    const { args } = await ranArgs();
    const link = args.indexOf(path.join(home, '.vimrc'));
    expect(args.slice(link - 2, link + 1)).toEqual(['--symlink', 'dotfiles/vimrc', path.join(home, '.vimrc')]);
    expect(shown(args)).toEqual(['dotfiles/vimrc', 'koala']);
  });

  it('is given a workspace, or a cache, that is reached through a link in the home', async () => {
    await inHome('disk/koala/shop/', 'disk/cache/uv/');
    await symlink(path.join(home, 'disk/koala'), path.join(home, 'work'));
    await symlink(path.join(home, 'disk/cache'), path.join(home, '.cache'));
    const { args } = await ranArgs({ workspace: path.join(home, 'work/shop') });
    const bound = args.flatMap((arg, at) => (arg === '--bind' ? [args[at + 2]!] : []));
    expect(bound).toEqual([path.join(home, 'disk/cache/uv'), path.join(home, 'disk/koala/shop')]);
    const links = args.flatMap((arg, at) => (arg === '--symlink' && args[at + 2]!.startsWith(`${home}/`) ? [args[at + 2]!] : []));
    expect(links.sort()).toEqual([path.join(home, '.cache'), path.join(home, 'work')]);
    expect(pairs(args, '--chdir')).toEqual([path.join(home, 'work/shop')]);
  });

  it('is given its sign-in folder where the agent looks for it, when that is a link to a folder kept elsewhere in the home', async () => {
    await inHome('dotfiles/claude/credentials.json');
    await symlink('dotfiles/claude', path.join(home, '.claude'));
    const { args } = await ranArgs({ keeps: [path.join(home, '.claude')] });
    const at = args.indexOf('--bind');
    expect(args.slice(at, at + 3)).toEqual(['--bind', path.join(home, '.claude'), path.join(home, '.claude')]);
    expect(shown(args)).toEqual(['koala']);
  });

  it('is shown nothing of the home at all when all of it is hidden, and may write in no cache', async () => {
    await inHome('notes/todo.md', '.npm/');
    const { args } = await ranArgs({ hides: ['~'] });
    expect(shown(args)).toEqual([]);
    expect(pairs(args, '--bind')).toEqual([workspace]);
  });

  it('may not write in a folder on the PATH that its sign-in folder holds', async () => {
    await inHome('.claude/local/bin/claude', '.claude/credentials.json');
    const { args } = await ranArgs({ keeps: [path.join(home, '.claude')] }, { PATH: `/usr/bin:/bin:${path.join(home, '.claude/local/bin')}` });
    const at = args.lastIndexOf(path.join(home, '.claude/local'));
    expect(args.slice(at - 2, at + 1)).toEqual(['--ro-bind', path.join(home, '.claude/local'), path.join(home, '.claude/local')]);
    expect(at).toBeGreaterThan(args.lastIndexOf(path.join(home, '.claude')));
  });

  it('is told where the person moved a build cache, and signs none of its commits with the person\'s key', async () => {
    const processes = recordingProcesses(() => ({}));
    await confinedOver(processes, place({ env: { PATH: '/usr/bin:/bin', CARGO_HOME: '/data/cargo', AWS_PROFILE: 'work' } }))({ workspace, hides: [] }).run({ command: '/usr/bin/env', args: [], env: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0' } });
    const { env } = processes.ran[0]!;
    expect(env).toMatchObject({ CARGO_HOME: '/data/cargo', GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_KEY_1: 'commit.gpgSign', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'tag.gpgSign', GIT_CONFIG_VALUE_2: 'false' });
    expect(env).not.toHaveProperty('AWS_PROFILE');
  });

  it('can read the cloud key file named in its own environment, and not one named only in the person\'s', async () => {
    await inHome('key.json');
    const key = path.join(home, 'key.json');
    expect(shown((await ranArgs({}, { GOOGLE_APPLICATION_CREDENTIALS: key })).args)).toEqual(['koala']);
    const processes = recordingProcesses(() => ({}));
    await confinedOver(processes, place())({ workspace, hides: [] }).run({ command: '/usr/bin/env', args: [], env: { GOOGLE_APPLICATION_CREDENTIALS: key } });
    expect(shown(processes.ran[0]!.args)).toEqual(['key.json', 'koala']);
  });

  it('is shown no part of /etc that holds the cluster\'s key or sudo\'s rules, and nothing of /run or /var', async () => {
    const { args } = await ranArgs();
    const shown = args.filter((arg) => arg.startsWith('/'));
    expect(shown.filter((one) => /^\/(run|var|root|boot|sys|home)?$/.test(one) && one !== '/')).toEqual([]);
    expect(shown).not.toContain('/etc');
    expect(shown.filter((one) => /rancher|sudo|shadow|koala-k3s|ssh\b/.test(one))).toEqual([]);
    expect(shown).toContain('/etc/resolv.conf');
    expect(shown).toContain('/etc/ssl');
  });

  it('is told nothing of the person\'s session, and is given /tmp as its own and Koala\'s name for its commits', async () => {
    const { env } = await ranArgs();
    expect(env).toMatchObject({ KEPT: 'yes', TMPDIR: '/tmp', GIT_AUTHOR_NAME: 'koala-machine', GIT_COMMITTER_EMAIL: 'machine@koala.local' });
    expect(env?.XDG_RUNTIME_DIR).toBeUndefined();
    expect(env?.DBUS_SESSION_BUS_ADDRESS).toBeUndefined();
  });

  it('can read the certificates the person\'s environment names', async () => {
    const own = path.join(home, 'office-ca.pem');
    await writeFile(own, 'PEM');
    expect(pairs((await ranArgs({}, { NODE_EXTRA_CA_CERTS: own })).args, '--ro-bind-try')).toContain(own);
  });

  it('can leave what Node measures of it in the folder the environment names for that, and only when it names one', async () => {
    const measured = path.join(home, 'measured', 'run');
    expect(pairs((await ranArgs({}, { NODE_V8_COVERAGE: measured })).args, '--bind')).toEqual([measured, workspace]);
    expect((await stat(measured)).isDirectory()).toBe(true);
    expect(pairs((await ranArgs()).args, '--bind')).toEqual([workspace]);
  });

  it('can read a program kept outside the home, and finds it under the name it was started by when that is a link', async () => {
    const tools = await realpath(await mkdtemp(path.join(os.tmpdir(), 'confinement-tools-')));
    const program = path.join(tools, 'kept', 'gemini');
    const bin = path.join(tools, 'bin');
    await mkdir(path.dirname(program));
    await mkdir(bin);
    await writeFile(program, 'x', { mode: 0o755 });
    await symlink(program, path.join(bin, 'gemini'));
    const processes = recordingProcesses(() => ({}));
    await confinedOver(processes, place({ env: { PATH: bin } }))({ workspace, hides: [] }).run({ command: 'gemini', args: [] });
    await rm(tools, { recursive: true, force: true });
    const { args } = processes.ran[0]!;
    const at = args.indexOf(program);
    expect(args.slice(at - 1, at + 2)).toEqual(['--ro-bind-try', program, program]);
    const linked = args.indexOf(path.join(bin, 'gemini'));
    expect(args.slice(linked - 2, linked + 1)).toEqual(['--symlink', program, path.join(bin, 'gemini')]);
    expect(args.slice(args.indexOf('--'))).toEqual(['--', path.join(bin, 'gemini')]);
  });

  it('puts a file over one in its workspace last, so what the agent wrote there is not read', async () => {
    const { args } = await ranArgs({ over: [{ from: '/clean/config', at: path.join(workspace, '.git/config') }] });
    const at = args.indexOf('/clean/config');
    expect(args.slice(at - 1, at + 2)).toEqual(['--ro-bind', '/clean/config', path.join(workspace, '.git/config')]);
    expect(at).toBeGreaterThan(args.lastIndexOf('--bind'));
  });
});

describe('a program that cannot be confined', () => {
  const failing = async (over: { command?: string; workspace?: string; processes?: ReturnType<typeof recordingProcesses> }) => {
    const processes = over.processes ?? recordingProcesses(() => ({}));
    const running = confinedOver(processes, place())({ workspace: over.workspace ?? workspace, hides: [] }).start({ command: over.command ?? '/usr/bin/env', args: [] });
    const failure = await running.ended.catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(ProcessNotStarted);
    await expect(running.exited).rejects.toThrow((failure as Error).message);
    expect(() => { running.stop('SIGTERM'); }).not.toThrow();
    return { failure: failure as ProcessNotStarted, processes };
  };

  it('is never started in a folder the person hid, and says so', async () => {
    const processes = recordingProcesses(() => ({}));
    await expect(confinedOver(processes, place())({ workspace, hides: ['~/koala'] }).run({ command: '/usr/bin/env', args: [] })).rejects.toThrow(`${workspace} is in ${path.join(home, 'koala')}, which you hid on this machine under Machines, so nothing is started there`);
    expect(processes.ran).toEqual([]);
  });

  it('is never started when bubblewrap is not on the machine, and says so', async () => {
    const { failure, processes } = await failing({ processes: recordingProcesses(() => undefined) });
    expect(failure.message).toContain('bubblewrap is not installed on this machine, and Koala starts nothing for an agent without it; Machines says how to install it');
    expect(processes.ran.map((run) => run.command)).toEqual([BWRAP]);
  });

  it('is said to be missing when it is not on the machine, starting nothing', async () => {
    const { failure, processes } = await failing({ command: 'no-such-agent' });
    expect(failure).toMatchObject({ code: 'ENOENT', reason: 'spawn no-such-agent ENOENT' });
    expect(processes.ran).toEqual([]);
  });

  it('is refused a workspace that is a link leading out of the folder it must be in', async () => {
    await mkdir(path.join(home, 'elsewhere'));
    await symlink(path.join(home, 'elsewhere'), path.join(home, 'koala', 'linked'));
    const processes = recordingProcesses(() => ({}));
    const within = path.join(home, 'koala');
    const linked = path.join(within, 'linked');
    await expect(confinedOver(processes, place())({ workspace: linked, within, hides: [] }).run({ command: '/usr/bin/env', args: [] })).rejects.toThrow(`${linked} leads out of ${within}`);
    expect(processes.ran).toEqual([]);
    await confinedOver(processes, place())({ workspace, within, hides: [] }).run({ command: '/usr/bin/env', args: [] });
    expect(processes.ran).toHaveLength(1);
  });

  it('is refused a workspace that holds the whole home, Koala\'s own folders or the system', async () => {
    await mkdir(path.join(home, '.config/koala'), { recursive: true });
    for (const wide of [home, path.dirname(home), path.join(home, '.config'), path.join(home, '.config/koala'), '/etc', '/']) {
      const { failure, processes } = await failing({ workspace: wide });
      expect(failure.message, wide).toContain(`${wide} cannot be an agent's workspace`);
      expect(processes.ran).toEqual([]);
    }
  });
});

describe('the programs of this machine', () => {
  const NO_SUCH_PROGRAM = 2 ** 30;

  it('names what a program started, and nothing for one that is gone', () => {
    expect(thisPlace().childrenOf(process.ppid)).toContain(process.pid);
    expect(thisPlace().childrenOf(NO_SUCH_PROGRAM)).toEqual([]);
  });

  it('signals a program, minds nothing when it is gone already, and says so when it may not', () => {
    const answers: Array<string | undefined> = [undefined, 'ESRCH', 'EPERM'];
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      const code = answers.shift();
      if (code) throw Object.assign(new Error(`kill ${code}`), { code });
      return true;
    });
    try {
      const { signal } = thisPlace();
      signal(-41, 'SIGTERM');
      expect(kill.mock.calls).toEqual([[-41, 'SIGTERM']]);
      expect(() => { signal(-41, 'SIGTERM'); }).not.toThrow();
      expect(() => { signal(-41, 'SIGTERM'); }).toThrow('kill EPERM');
    } finally {
      kill.mockRestore();
    }
  });
});

describe('stopping a program started for an agent', () => {
  const running = (childrenOf: () => number[]) => {
    const outer: string[] = [];
    const inner: Array<[number, string]> = [];
    let end: (result: ProcessResult) => void = () => undefined;
    const ended = new Promise<ProcessResult>((done) => { end = done; });
    const base: Starts = {
      start: (): Followed => ({ pid: 40, stop: (signal) => { outer.push(signal ?? 'SIGKILL'); }, exited: ended.then(({ code }) => ({ code })), ended }),
    };
    const followed = confinedOver(base, place({ childrenOf, signal: (pid, signal) => { inner.push([pid, signal]); } }))({ workspace, hides: [] }).start({ command: '/usr/bin/env', args: [] });
    return { followed, outer, inner, end };
  };

  it('asks the program inside itself, not bubblewrap, so it can end what it was doing, and says which signal ended it', async () => {
    const { followed, outer, inner, end } = running(() => [41]);
    followed.stop('SIGTERM');
    expect(inner).toEqual([[-41, 'SIGTERM']]);
    expect(outer).toEqual([]);
    end({ code: 143, stdout: 'partway', stderr: '' });
    expect(await followed.ended).toEqual({ code: 128, signal: 'SIGTERM', stdout: 'partway', stderr: '' });
    expect(await followed.exited).toEqual({ code: 128, signal: 'SIGTERM' });
  });

  it('kills bubblewrap when it must end at once or nothing runs inside yet, which ends all of it', () => {
    const inside = running(() => [41]);
    inside.followed.stop();
    expect([inside.outer, inside.inner]).toEqual([['SIGKILL'], []]);
    const early = running(() => []);
    early.followed.stop('SIGTERM');
    expect([early.outer, early.inner]).toEqual([['SIGTERM'], []]);
  });

  it('keeps the code a program ended with on its own', async () => {
    const { followed, end } = running(() => [41]);
    end({ code: 143, stdout: '', stderr: '' });
    expect(await followed.ended).toMatchObject({ code: 143 });
    expect(await followed.exited).toEqual({ code: 143 });
  });
});
