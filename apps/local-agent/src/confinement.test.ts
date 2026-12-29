import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProcessNotStarted, type Followed, type ProcessResult, type Streams } from '@koala/engine-core/processes';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { BWRAP, confinedOver, type Place } from './confinement.js';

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
  await confinedOver(processes, place(env.PATH ? {} : { env: { PATH: '/usr/bin:/bin', ...env } }))({ workspace, ...reach }).run({ command: '/usr/bin/env', args: ['true'], cwd: workspace, env: { KEPT: 'yes', XDG_RUNTIME_DIR: '/run/user/1', DBUS_SESSION_BUS_ADDRESS: 'unix:x' } });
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

  it('is given an empty home and /tmp first, then only its sign-in folder and its workspace to write in', async () => {
    const { args } = await ranArgs({ keeps: [path.join(home, '.claude')], hides: [path.join(home, '.claude', 'other')] });
    expect(pairs(args, '--tmpfs')).toEqual(['/tmp', home, path.join(home, '.claude', 'other')]);
    expect(pairs(args, '--bind')).toEqual([path.join(home, '.claude'), workspace]);
    expect(args.indexOf('--tmpfs')).toBeLessThan(args.indexOf('--bind'));
    expect(args.slice(args.indexOf('--') - 2, args.indexOf('--'))).toEqual(['--remount-ro', '/']);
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
    const running = confinedOver(processes, place())({ workspace: over.workspace ?? workspace }).start({ command: over.command ?? '/usr/bin/env', args: [] });
    const failure = await running.ended.catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(ProcessNotStarted);
    await expect(running.exited).rejects.toThrow((failure as Error).message);
    return { failure: failure as ProcessNotStarted, processes };
  };

  it('is never started when bubblewrap is not on the machine, and says so', async () => {
    const { failure, processes } = await failing({ processes: recordingProcesses(() => undefined) });
    expect(failure.message).toContain('bubblewrap is not installed on this machine, and Koala starts nothing for an agent without it');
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
    await expect(confinedOver(processes, place())({ workspace: linked, within }).run({ command: '/usr/bin/env', args: [] })).rejects.toThrow(`${linked} leads out of ${within}`);
    expect(processes.ran).toEqual([]);
    await confinedOver(processes, place())({ workspace, within }).run({ command: '/usr/bin/env', args: [] });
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

describe('stopping a program started for an agent', () => {
  const running = (childrenOf: () => number[]) => {
    const outer: string[] = [];
    const inner: Array<[number, string]> = [];
    let end: (result: ProcessResult) => void = () => undefined;
    const ended = new Promise<ProcessResult>((done) => { end = done; });
    const base: Streams = {
      pipe: async () => { throw new Error('nothing is piped here'); },
      follow: () => { throw new Error('nothing is followed here'); },
      start: (): Followed => ({ pid: 40, stop: (signal) => { outer.push(signal ?? 'SIGKILL'); }, exited: ended.then(({ code }) => ({ code })), ended }),
    };
    const followed = confinedOver(base, place({ childrenOf, signal: (pid, signal) => { inner.push([pid, signal]); } }))({ workspace }).start({ command: '/usr/bin/env', args: [] });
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
