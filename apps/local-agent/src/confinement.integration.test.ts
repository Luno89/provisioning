import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nodeRunner, nodeStreams } from '@koala/engine-core/node-processes';
import { confinedOver, thisPlace, type Reach } from './confinement.js';

let base: string;
let home: string;
let workspace: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'confinement-real-')));
  home = path.join(base, 'home');
  workspace = path.join(home, 'koala', 'shop');
  for (const folder of [workspace, path.join(home, '.ssh'), path.join(home, '.codex'), path.join(home, '.claude'), path.join(home, '.config/koala'), path.join(home, 'koala/other')]) await mkdir(folder, { recursive: true });
  await writeFile(path.join(home, '.ssh/id_ed25519'), 'PRIVATE');
  await writeFile(path.join(home, '.codex/auth.json'), 'ANOTHER AGENT');
  await writeFile(path.join(home, '.claude/credentials.json'), 'ITS OWN');
  await writeFile(path.join(home, '.config/koala/machine.json'), 'KOALA');
  await writeFile(path.join(home, 'koala/other/notes.md'), 'OTHER WORK');
  await writeFile(path.join(workspace, 'notes.md'), 'THE WORK');
});
afterEach(async () => { await rm(base, { recursive: true, force: true }); });

const here = () => confinedOver(nodeRunner, { ...thisPlace(), home });
const sh = (script: string, reach: Partial<Reach> = {}) => here()({ workspace, keeps: [path.join(home, '.claude')], ...reach }).run({ command: 'sh', args: ['-c', script], env: { HOME: home } });

describe('a program started for an agent, in the real bubblewrap', () => {
  it('reads and writes its workspace and its own sign-in folder, and what it wrote is there afterwards', async () => {
    const ran = await sh('cat notes.md ~/.claude/credentials.json && pwd && echo made > new.md && echo renewed > ~/.claude/credentials.json');
    expect(ran).toMatchObject({ code: 0, stdout: `THE WORKITS OWN${workspace}\n` });
    expect(await readFile(path.join(workspace, 'new.md'), 'utf8')).toBe('made\n');
    expect(await readFile(path.join(home, '.claude/credentials.json'), 'utf8')).toBe('renewed\n');
  });

  it('cannot read anything else in the home: keys, another agent\'s sign-in, Koala\'s own state or another project', async () => {
    for (const file of ['.ssh/id_ed25519', '.codex/auth.json', '.config/koala/machine.json', 'koala/other/notes.md']) {
      expect(await readFile(path.join(home, file), 'utf8')).not.toBe('');
      const ran = await sh(`cat ~/${file}`);
      expect(ran.code, file).toBe(1);
      expect(ran.stderr, file).toContain('No such file or directory');
    }
    expect((await sh('ls -A ~')).stdout.split('\n').filter(Boolean).sort()).toEqual(['.claude', 'koala']);
  });

  it('cannot reach the cluster\'s key, sudo\'s rules, Docker\'s or containerd\'s socket, or the person\'s session', async () => {
    const ran = await sh('ls -d /etc/rancher /etc/sudoers.d /etc/koala /run /var/run /var/lib /root /home/*/.kube; env');
    expect(ran.stderr.split('\n').filter((line) => line.includes('No such file or directory'))).toHaveLength(8);
    expect(ran.stdout).not.toMatch(/^\/(etc|run|var|root|home)/m);
    expect(ran.stdout).not.toMatch(/XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS/);
  });

  it('cannot write outside its workspace so that anything outside sees it', async () => {
    const ran = await sh('echo x > ~/.bashrc; echo x > /tmp/left; echo x > ../escaped.md; echo x > /usr/x; echo x > /etc/x; echo x > /x; true');
    expect(ran.stderr.match(/Read-only file system/g)).toHaveLength(3);
    for (const file of [path.join(home, '.bashrc'), path.join(home, 'koala/escaped.md')]) await expect(stat(file)).rejects.toThrow('ENOENT');
  });

  it('cannot become root: a setuid program gives it nothing, it holds no capability, and it sees no process but its own', async () => {
    const ran = await sh('grep -E "^(NoNewPrivs|CapEff|CapPrm|CapBnd)" /proc/self/status; ls -d /proc/[0-9]* | wc -l; sudo -n id');
    expect(ran.stdout).toMatch(/NoNewPrivs:\t1/);
    expect(ran.stdout.match(/Cap(Eff|Prm|Bnd):\t0{16}/g)).toHaveLength(3);
    expect(Number(ran.stdout.trim().split('\n').at(-1))).toBeLessThan(6);
    expect(ran.stdout).not.toContain('uid=0');
    expect(ran.code).not.toBe(0);
  });

  it('reaches the network, where its model and Koala\'s tools are', async () => {
    const server = createServer((_request, response) => { response.end('answered'); });
    await new Promise<void>((listening) => { server.listen(0, '127.0.0.1', listening); });
    try {
      const { port } = server.address() as AddressInfo;
      const ran = await here()({ workspace }).run({ command: process.execPath, args: ['-e', `fetch('http://127.0.0.1:${port}').then((a) => a.text()).then(console.log)`] });
      expect(ran).toMatchObject({ code: 0, stdout: 'answered\n' });
    } finally {
      await new Promise((closed) => { server.close(closed); });
    }
  });

  it('reads the clean file put over one it wrote, and cannot change it', async () => {
    await mkdir(path.join(workspace, '.git'));
    await writeFile(path.join(workspace, '.git/config'), 'planted');
    const clean = path.join(base, 'clean');
    await writeFile(clean, 'clean');
    const ran = await sh('cat .git/config; echo x > .git/config', { over: [{ from: clean, at: path.join(workspace, '.git/config') }] });
    expect(ran.stdout).toBe('clean');
    expect(ran.stderr).toContain('Read-only file system');
  });

  const untilUp = (trap: string) => {
    let up: () => void = () => undefined;
    const started = new Promise<void>((done) => { up = done; });
    const running = here()({ workspace }).start({ command: 'sh', args: ['-c', `${trap}\necho up; while :; do read -r line; done`] }, { input: new PassThrough(), group: true, heard: { stdout: (chunk) => { if (chunk.includes('up')) up(); } } });
    return { running, started };
  };

  it('hears it is asked to stop and ends its own way, and is gone with everything it started when it is killed', async () => {
    const asked = untilUp('trap "echo saved > saved.md; exit 7" TERM');
    await asked.started;
    asked.running.stop('SIGTERM');
    expect(await asked.running.exited).toEqual({ code: 7 });
    expect(await readFile(path.join(workspace, 'saved.md'), 'utf8')).toBe('saved\n');

    const deaf = untilUp('trap "" TERM; sleep 600 &');
    await deaf.started;
    const inside = await nodeRunner.run({ command: 'ps', args: ['--ppid', String(deaf.running.pid), '-o', 'pid='] });
    deaf.running.stop('SIGKILL');
    expect(await deaf.running.exited).toMatchObject({ signal: 'SIGKILL' });
    const init = Number(inside.stdout.trim());
    expect(init).toBeGreaterThan(0);
    while ((await nodeRunner.run({ command: 'ps', args: ['-p', String(init), '-o', 'stat='] })).stdout.trim().replace(/^Z.*/, '')) await new Promise((next) => setImmediate(next));
  });

  it('is not started at all when bubblewrap is not there', async () => {
    const without = confinedOver({ ...nodeStreams, start: (run, io) => nodeStreams.start({ ...run, command: path.join(base, 'no-bwrap') }, io) }, { ...thisPlace(), home });
    await expect(without({ workspace }).run({ command: 'sh', args: ['-c', 'echo ran > ran.md'] })).rejects.toThrow('bubblewrap is not installed on this machine');
    await expect(stat(path.join(workspace, 'ran.md'))).rejects.toThrow('ENOENT');
  });
});
