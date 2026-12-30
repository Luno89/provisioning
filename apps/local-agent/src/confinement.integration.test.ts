import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nodeRunner, nodeStreams } from '@koala/engine-core/node-processes';
import type { Named } from '@koala/engine-core/processes';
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

const at = (file: string): string => path.join(home, file);
const put = async (file: string, text: string): Promise<void> => {
  await mkdir(path.dirname(at(file)), { recursive: true });
  await writeFile(at(file), text);
};
const ENV = { PATH: process.env.PATH };
const here = (env: Named = ENV) => confinedOver(nodeRunner, { ...thisPlace(), home, env });
const sh = (script: string, reach: Partial<Reach> = {}, env: Named = ENV) => here(env)({ workspace, keeps: [path.join(home, '.claude')], hides: [], ...reach }).run({ command: 'sh', args: ['-c', script], env: { HOME: home } });

describe('a program started for an agent, in the real bubblewrap', () => {
  it('reads and writes its workspace and its own sign-in folder, and what it wrote is there afterwards', async () => {
    const ran = await sh('cat notes.md ~/.claude/credentials.json && pwd && echo made > new.md && echo renewed > ~/.claude/credentials.json');
    expect(ran).toMatchObject({ code: 0, stdout: `THE WORKITS OWN${workspace}\n` });
    expect(await readFile(path.join(workspace, 'new.md'), 'utf8')).toBe('made\n');
    expect(await readFile(path.join(home, '.claude/credentials.json'), 'utf8')).toBe('renewed\n');
  });

  it('cannot read what the home keeps secret, of any kind, by its name or through a link in the workspace', async () => {
    const secrets = [
      '.ssh/id_ed25519', '.ssh/config', '.gnupg/private-keys-v1.d/key', '.aws/credentials', '.config/gcloud/credentials.db', '.azure/msal_token_cache.json', '.okta/okta.yaml', '.oci/config', '.config/doctl/config.yaml',
      '.vault-token', '.terraform.d/credentials.tfrc.json', '.terraformrc', '.databrickscfg', '.pgpass', '.config/op/config', '.kube/config', '.docker/config.json', '.git-credentials', '.netrc', '.config/gh/hosts.yml',
      '.npmrc', '.pypirc', '.cargo/credentials', '.cargo/credentials.toml', '.gradle/gradle.properties', '.m2/settings.xml', '.m2/settings-security.xml', '.config/google-chrome/Default/Cookies', '.config/chromium/Default/Cookies',
      '.config/BraveSoftware/x/Cookies', '.config/microsoft-edge/Default/Cookies', '.config/vivaldi/Default/Cookies', '.mozilla/firefox/p/logins.json', 'snap/firefox/common/logins.json', '.var/app/org.mozilla.firefox/logins.json',
      '.password-store/bank.gpg', 'Passwords.kdbx', '.local/share/keyrings/login.keyring', '.pki/nssdb/key4.db', '.config/keepassxc/keepassxc.ini', '.config/Bitwarden/data.json', '.config/1Password/settings.json',
      '.bash_history', '.zsh_history', '.local/share/fish/fish_history', '.python_history', '.node_repl_history', '.lesshst', '.psql_history', '.mysql_history',
      '.codex/auth.json', '.claude.json', '.gemini/oauth_creds.json', '.config/goose/config.yaml', '.config/koala/machine.json', '.local/share/koala/state', '.env', '.env.local',
    ];
    for (const file of secrets) await put(file, 'MADE-UP SECRET');
    await symlink(home, path.join(workspace, 'to-home'));
    const reads = secrets.flatMap((file) => [`~/${file}`, `to-home/${file}`]).map((file) => `cat ${file} && echo "READ ${file}"`);
    const ran = await sh(`${reads.join('\n')}\ntrue`);
    expect(ran.stdout).toBe('');
    expect(ran.stderr.match(/No such file or directory/g)).toHaveLength(secrets.length * 2);
    expect((await sh('ls -A ~')).stdout.split('\n').filter(Boolean)).not.toEqual(expect.arrayContaining(['.env']));
  });

  it('cannot read a secret that a setting of the person\'s or a link of theirs keeps elsewhere, there either', async () => {
    const env = {
      ...ENV, GNUPGHOME: at('moved/gnupg'), KUBECONFIG: `${at('moved/kube-a')}:${at('moved/kube-b')}`, CARGO_HOME: at('moved/cargo'), AWS_CONFIG_FILE: at('moved/aws-config'), AWS_SHARED_CREDENTIALS_FILE: at('moved/aws-credentials'),
      DOCKER_CONFIG: at('moved/docker'), NPM_CONFIG_USERCONFIG: at('moved/npmrc'), GIT_CONFIG_GLOBAL: at('moved/git/config'), XDG_CONFIG_HOME: at('moved/config'), XDG_DATA_HOME: at('moved/share'), CODEX_HOME: at('moved/codex'),
    };
    const secrets = [
      'moved/gnupg/key', 'moved/kube-a', 'moved/kube-b', 'moved/cargo/credentials.toml', 'moved/aws-config', 'moved/aws-credentials', 'moved/docker/config.json', 'moved/npmrc', 'moved/git/.git-credentials',
      'moved/config/gh/hosts.yml', 'moved/share/keyrings/login.keyring', 'moved/codex/auth.json', 'dotfiles/netrc', 'dotfiles/aws/credentials',
    ];
    for (const file of secrets) await put(file, 'MADE-UP SECRET');
    await put('moved/readable', 'ORDINARY');
    await symlink('dotfiles/netrc', at('.netrc'));
    await symlink(at('dotfiles/aws'), at('.aws'));
    const ran = await sh(`${[...secrets, '.netrc', '.aws/credentials'].map((file) => `cat ~/${file}`).join('\n')}\ncat ~/moved/readable`, {}, env);
    expect(ran.stdout).toBe('ORDINARY');
    expect(ran.stderr.match(/No such file or directory/g)).toHaveLength(secrets.length + 2);
  });

  it('cannot read a secret written over, or first made, while it runs', async () => {
    await put('.git-credentials', 'OLD SECRET');
    let said: (text: string) => void = () => undefined;
    const up = new Promise<string>((done) => { said = done; });
    const input = new PassThrough();
    const running = here()({ workspace, hides: [] }).start({ command: 'sh', args: ['-c', 'echo up; read -r go; cat ~/.git-credentials ~/.netrc; true'], env: { HOME: home } }, { input, heard: { stdout: (chunk) => { said(chunk); } } });
    await up;
    await put('fresh', 'NEW SECRET');
    await rename(at('fresh'), at('.git-credentials'));
    await put('.netrc', 'NEW SECRET');
    input.end('go\n');
    expect(await running.ended).toMatchObject({ code: 0, stdout: 'up\n' });
  });

  it('reads the rest of the home, the public side of its SSH folder and another project, and writes in none of it', async () => {
    await put('notes/todo.md', 'ORDINARY');
    await put('.gitconfig', '[user]\n');
    await put('.bashrc', 'true\n');
    await put('.ssh/id_ed25519.pub', 'PUBLIC');
    await put('.ssh/known_hosts', 'HOSTS');
    const ran = await sh('cat ~/notes/todo.md ~/koala/other/notes.md ~/.ssh/id_ed25519.pub ~/.ssh/known_hosts');
    expect(ran).toMatchObject({ code: 0, stdout: 'ORDINARYOTHER WORKPUBLICHOSTS' });
    const files = ['notes/todo.md', 'notes/new.md', 'koala/other/notes.md', '.gitconfig', '.bashrc', '.ssh/known_hosts'];
    const wrote = await sh(`${files.map((file) => `echo x > ~/${file}`).join('\n')}\nrm -f ~/.bashrc; mv ~/.gitconfig ~/other; true`);
    expect(wrote.stderr.match(/Read-only file system/g)?.length).toBeGreaterThanOrEqual(files.length);
    expect(await readFile(at('.bashrc'), 'utf8')).toBe('true\n');
    expect(await readFile(at('.gitconfig'), 'utf8')).toBe('[user]\n');
    expect(await readFile(at('notes/todo.md'), 'utf8')).toBe('ORDINARY');
  });

  it('writes in the build caches that are there, also where the person moved one, and nothing it writes for an absent one stays', async () => {
    for (const cache of ['.npm', '.cargo/registry', '.cargo/bin', 'big/pip']) await mkdir(at(cache), { recursive: true });
    const ran = await sh('echo a > ~/.npm/a; echo a > ~/.cargo/registry/a; echo a > "$PIP_CACHE_DIR/a"; mkdir -p ~/.cargo/git; echo x > ~/.cargo/bin/x; true', {}, { ...ENV, PIP_CACHE_DIR: at('big/pip') });
    expect(ran.stderr.trim().split('\n')).toEqual([expect.stringContaining(`${at('.cargo/bin/x')}: Read-only file system`)]);
    for (const file of ['.npm/a', '.cargo/registry/a', 'big/pip/a']) expect(await readFile(at(file), 'utf8'), file).toBe('a\n');
    await expect(stat(at('.cargo/git'))).rejects.toThrow('ENOENT');
  });

  it('cannot read what the person hid, wherever it is: in the home, inside the workspace or by the home as a whole', async () => {
    await put('clients/contract.md', 'PRIVATE');
    await put('koala/shop/private/plan.md', 'PRIVATE');
    const ran = await sh('cat ~/clients/contract.md private/plan.md ~/koala/other/notes.md', { hides: ['~/clients', at('koala/shop/private')] });
    expect(ran.stdout).toBe('OTHER WORK');
    expect(ran.stderr.match(/No such file or directory/g)).toHaveLength(2);
    const nothing = await sh('cat notes.md ~/.claude/credentials.json; ls -A ~ ~/koala', { hides: ['~'] });
    expect(nothing.stdout).toBe(`THE WORKITS OWN${home}:\n.claude\nkoala\n\n${home}/koala:\nshop\n`);
  });

  it('sees no socket or pipe kept in the home, by which another program could act for it', async () => {
    const server = createServer();
    await new Promise<void>((listening) => { server.listen(at('agent.sock'), listening); });
    try {
      expect((await sh('ls -A ~')).stdout.split('\n')).not.toContain('agent.sock');
    } finally {
      await new Promise((closed) => { server.close(closed); });
    }
  });

  it('finds its workspace, its sign-in folder and the home itself where they are named, when each is a link', async () => {
    const linked = path.join(base, 'linked');
    await symlink(home, linked);
    await put('dotfiles/agent/token', 'ITS OWN');
    await symlink(at('dotfiles/agent'), at('.agent'));
    await symlink(at('koala'), at('work'));
    const place = { ...thisPlace(), home: linked, env: ENV };
    const ran = await confinedOver(nodeRunner, place)({ workspace: path.join(linked, 'work/shop'), keeps: [path.join(linked, '.agent')], hides: ['~/.agent'] })
      .run({ command: 'sh', args: ['-c', `cat notes.md ~/.agent/token ${at('koala/other/notes.md')}; cat ~/dotfiles/agent/token ${at('.ssh/id_ed25519')}; echo made > made.md; true`], env: { HOME: linked } });
    expect(ran.stdout).toBe('THE WORKITS OWNOTHER WORK');
    expect(ran.stderr.match(/No such file or directory/g)).toHaveLength(2);
    expect(await readFile(path.join(workspace, 'made.md'), 'utf8')).toBe('made\n');
  });

  it('cannot reach the cluster\'s key, sudo\'s rules, Docker\'s or containerd\'s socket, or the person\'s session', async () => {
    const ran = await sh('ls -d /etc/rancher /etc/sudoers.d /etc/koala /run /var/run /var/lib /root /home/*/.kube; env');
    expect(ran.stderr.split('\n').filter((line) => line.includes('No such file or directory'))).toHaveLength(8);
    expect(ran.stdout).not.toMatch(/^\/(etc|run|var|root|home)/m);
    expect(ran.stdout).not.toMatch(/XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS/);
  });

  it('cannot write outside its workspace so that anything outside sees it', async () => {
    const ran = await sh('echo x > ~/.bashrc; echo x > /tmp/left; echo x > ../escaped.md; echo x > /usr/x; echo x > /etc/x; echo x > /x; true');
    expect(ran.stderr.match(/Read-only file system/g)).toHaveLength(4);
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
      const ran = await here()({ workspace, hides: [] }).run({ command: process.execPath, args: ['-e', `fetch('http://127.0.0.1:${port}').then((a) => a.text()).then(console.log)`] });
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
    const running = here()({ workspace, hides: [] }).start({ command: 'sh', args: ['-c', `${trap}\necho up; while :; do read -r line; done`] }, { input: new PassThrough(), group: true, heard: { stdout: (chunk) => { if (chunk.includes('up')) up(); } } });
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
    await expect(without({ workspace, hides: [] }).run({ command: 'sh', args: ['-c', 'echo ran > ran.md'] })).rejects.toThrow('bubblewrap is not installed on this machine');
    await expect(stat(path.join(workspace, 'ran.md'))).rejects.toThrow('ENOENT');
  });
});
