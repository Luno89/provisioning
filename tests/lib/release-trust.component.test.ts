import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { spawnScript } from '../coupling/shell-trace.js';
import { freshPlaces } from './fresh-places.js';

const ROOT_NODE = new URL('../../scripts/root-node/', import.meta.url).pathname;
const VERIFY = join(ROOT_NODE, 'verify-release.sh');
const INSTALL = join(ROOT_NODE, 'install-root.sh');
const WORKFLOWS = new URL('../../.github/workflows/', import.meta.url).pathname;
const NAMED = 'scripts/root-node/release-signers';

const place = freshPlaces('release-trust-');
const scratch = (name: string) => {
  const dir = join(place(), name);
  mkdirSync(dir);
  return dir;
};

const run = (cwd: string, command: string, ...args: string[]) => execFileSync(command, args, { cwd, encoding: 'utf8' }).trim();
const git = (dir: string, ...args: string[]) => run(dir, 'git', '-c', 'user.email=t@t', '-c', 'user.name=t', ...args);

interface Key { key: string; signer: string; fingerprint: string }

function signingKey(): Key {
  const key = join(scratch('release-key-'), 'key');
  run(tmpdir(), 'ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'throwaway release key', '-f', key);
  return {
    key,
    signer: `koala-release namespaces="git" ${readFileSync(`${key}.pub`, 'utf8').trim()}`,
    fingerprint: run(tmpdir(), 'ssh-keygen', '-lf', `${key}.pub`).split(' ')[1]!,
  };
}

function write(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

function commit(dir: string, files: Record<string, string>, message = 'a commit'): string {
  for (const [path, text] of Object.entries(files)) write(dir, path, text);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', message);
  return git(dir, 'rev-parse', 'HEAD');
}

const signersOf = (...keys: Key[]) => `${keys.map((one) => one.signer).join('\n')}\n`;

function repo(...signers: Key[]): string {
  const dir = scratch('release-repo-');
  git(dir, 'init', '-q', '-b', 'main');
  mkdirSync(join(dir, 'scripts/root-node'), { recursive: true });
  copyFileSync(VERIFY, join(dir, 'scripts/root-node/verify-release.sh'));
  commit(dir, signers.length ? { [NAMED]: signersOf(...signers) } : { README: 'x' });
  return dir;
}

const shipped = (name: string) => `${name}\n\nShipped and released from abc after def: a test.`;

const tag = (dir: string, name: string, key?: Key) => git(dir,
  ...(key ? ['-c', 'gpg.format=ssh', '-c', `user.signingkey=${key.key}`] : []), 'tag', ...(key ? ['-s'] : ['-a']), name, '-m', shipped(name));

function trusting(...keys: Key[]): string {
  const file = join(scratch('root-signers-'), 'release-signers');
  writeFileSync(file, signersOf(...keys));
  return file;
}

function strangerAdded(dir: string, owner: Key, signers: (stranger: Key) => Key[] = (stranger) => [owner, stranger]): Key {
  const stranger = signingKey();
  tag(dir, 'v2026.10.01', owner);
  commit(dir, { [NAMED]: signersOf(...signers(stranger)) });
  return stranger;
}

const verify = (args: string[], signers?: string) =>
  spawnScript(VERIFY, args, { encoding: 'utf8', env: { ...process.env, ...(signers ? { RELEASE_SIGNERS: signers } : {}) } });

describe('a release tag root will move onto', () => {
  it('is signed by a key root trusts, and names its commit', () => {
    const owner = signingKey();
    const dir = repo();
    tag(dir, 'v2026.10.25', owner);
    const verified = verify(['tag', dir, 'v2026.10.25'], trusting(owner));
    expect(verified.status).toBe(0);
    expect(verified.stdout.trim()).toBe(git(dir, 'rev-parse', 'HEAD'));
  });

  it.each([['unsigned', undefined], ['when signed by a key root does not trust', signingKey]])('is refused %s', (_, by) => {
    const dir = repo();
    tag(dir, 'v2026.10.25', by?.());
    const verified = verify(['tag', dir, 'v2026.10.25'], trusting(signingKey()));
    expect(verified.status).toBe(1);
    expect(verified.stderr).toContain('v2026.10.25 is not signed by a key in');
  });

  it('is refused when it is a branch or a lightweight tag', () => {
    const dir = repo();
    git(dir, 'tag', 'v2026.10.25');
    const verified = verify(['tag', dir, 'v2026.10.25'], trusting(signingKey()));
    expect(verified.status).toBe(1);
    expect(verified.stderr).toContain('v2026.10.25 is not an annotated tag');
  });
});

describe('the release a tag comes after names who may sign it', () => {
  it('passes a tag signed by a key the release before it names', () => {
    const owner = signingKey();
    const dir = repo(owner);
    tag(dir, 'v2026.10.01', owner);
    const next = commit(dir, { README: 'y' });
    tag(dir, 'v2026.10.02', owner);
    const verified = verify(['after', dir, 'v2026.10.02']);
    expect(verified.stderr).toBe('');
    expect(verified.status).toBe(0);
    expect(verified.stdout.trim()).toBe(next);
  });

  it('refuses a tag whose own commit adds the key that signed it', () => {
    const owner = signingKey();
    const dir = repo(owner);
    const stranger = strangerAdded(dir, owner);
    tag(dir, 'v2026.10.02', stranger);
    const verified = verify(['after', dir, 'v2026.10.02']);
    expect(verified.status).toBe(1);
    expect(verified.stderr).toContain(`v2026.10.02 is not signed by a key in v2026.10.01's ${NAMED}`);
  });

  it('refuses a dependency image tag signed by a key main added without a signed release', () => {
    const owner = signingKey();
    const dir = repo(owner);
    const stranger = strangerAdded(dir, owner, (added) => [added]);
    tag(dir, 'image-caddy-2.10.2-abc', stranger);
    const verified = verify(['after', dir, 'image-caddy-2.10.2-abc']);
    expect(verified.status).toBe(1);
    expect(verified.stderr).toContain(`image-caddy-2.10.2-abc is not signed by a key in v2026.10.01's ${NAMED}`);
  });

  it('refuses a tag no release comes before, saying so', () => {
    const owner = signingKey();
    const dir = repo(owner);
    tag(dir, 'v2026.10.01', owner);
    const verified = verify(['after', dir, 'v2026.10.01']);
    expect(verified.status).toBe(1);
    expect(verified.stderr).toContain('no release comes before v2026.10.01');
  });
});

describe('root changes who it trusts only through a release its signers signed', () => {
  it('takes the signers a release it trusts names, and then trusts what they sign', () => {
    const owner = signingKey();
    const next = signingKey();
    const dir = repo(owner);
    commit(dir, { [NAMED]: signersOf(owner, next) });
    tag(dir, 'v2026.10.01', owner);
    commit(dir, { README: 'y' });
    tag(dir, 'v2026.10.02', next);
    const signers = trusting(owner);
    expect(verify(['tag', dir, 'v2026.10.02'], signers).status).toBe(1);
    const adopted = verify(['adopt', dir, 'v2026.10.01'], signers);
    expect(adopted.status).toBe(0);
    expect(adopted.stderr).toContain(`root trusts ${owner.fingerprint},${next.fingerprint}`);
    expect(readFileSync(signers, 'utf8')).toBe(signersOf(owner, next));
    expect(verify(['tag', dir, 'v2026.10.02'], signers).status).toBe(0);
  });

  it('refuses a tag whose own commit adds the key that signed it, and keeps what it trusts', () => {
    const owner = signingKey();
    const stranger = signingKey();
    const dir = repo(owner);
    commit(dir, { [NAMED]: signersOf(owner, stranger) });
    tag(dir, 'v2026.10.01', stranger);
    const signers = trusting(owner);
    const adopted = verify(['adopt', dir, 'v2026.10.01'], signers);
    expect(adopted.status).toBe(1);
    expect(adopted.stderr).toContain(`v2026.10.01 is not signed by a key in ${signers}`);
    expect(readFileSync(signers, 'utf8')).toBe(signersOf(owner));
  });

  it('refuses a signed release that names no signers, and keeps what it trusts', () => {
    const owner = signingKey();
    const dir = repo();
    tag(dir, 'v2026.10.01', owner);
    const signers = trusting(owner);
    const adopted = verify(['adopt', dir, 'v2026.10.01'], signers);
    expect(adopted.status).toBe(1);
    expect(adopted.stderr).toContain(`v2026.10.01 names no release signers in ${NAMED}, so root keeps trusting ${owner.fingerprint}`);
    expect(readFileSync(signers, 'utf8')).toBe(signersOf(owner));
  });
});

describe('installing root trusts only the keys the installer names', () => {
  function installer(trusted: Key[]): string {
    const dir = scratch('installer-');
    const text = readFileSync(INSTALL, 'utf8').replace(/^TRUSTED_SIGNERS=.*$/m, `TRUSTED_SIGNERS="${trusted.map((one) => one.fingerprint).join(' ')}"`);
    writeFileSync(join(dir, 'install-root.sh'), text);
    for (const [name, body] of Object.entries({ id: 'echo 0', dnf: 'exit 0' })) {
      writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(dir, name), 0o755);
    }
    return dir;
  }

  function origin(owner: Key): string {
    const dir = repo(owner);
    commit(dir, { 'scripts/root-node/almalinux.sh': 'echo "the release is checked out" >&2\nexit 7\n' });
    return dir;
  }

  function install(from: string, trusted: Key[], signers = join(scratch('etc-koala-'), 'release-signers')) {
    const tools = installer(trusted);
    const target = join(scratch('opt-'), 'nowrinkles');
    git(tmpdir(), 'clone', '-q', from, target);
    const ran = spawnSync('bash', [join(tools, 'install-root.sh')], {
      encoding: 'utf8', input: '',
      env: { ...process.env, PATH: `${tools}:${process.env.PATH}`, REPO_DIR: target, RELEASE_SIGNERS: signers },
    });
    return { ...ran, signers, head: git(target, 'rev-parse', 'HEAD') };
  }

  it('installs a release signed by a key it names, and root then trusts only that key', () => {
    const owner = signingKey();
    const from = origin(owner);
    tag(from, 'v2026.10.01', owner);
    const tagged = git(from, 'rev-parse', 'v2026.10.01^{commit}');
    const installed = install(from, [owner]);
    expect(installed.stderr).toContain('the release is checked out');
    expect(installed.status).toBe(7);
    expect(installed.head).toBe(tagged);
    expect(readFileSync(installed.signers, 'utf8')).toBe(signersOf(owner));
  });

  it('refuses a tag whose own commit adds the key that signed it, and trusts nothing', () => {
    const owner = signingKey();
    const from = origin(owner);
    const stranger = strangerAdded(from, owner);
    tag(from, 'v2026.10.02', stranger);
    const installed = install(from, [owner]);
    expect(installed.status).toBe(1);
    expect(installed.stdout).toContain(`Refusing v2026.10.02: it is not signed by one of the keys this installer trusts (${owner.fingerprint})`);
    expect(existsSync(installed.signers)).toBe(false);
  });

  it('never trusts a key main added without a signed release', () => {
    const owner = signingKey();
    const from = origin(owner);
    strangerAdded(from, owner);
    const installed = install(from, [owner]);
    expect(installed.status).toBe(7);
    expect(readFileSync(installed.signers, 'utf8')).toBe(signersOf(owner));
  });

  it('keeps what an installed root already trusts, and says the installer\'s keys are not used', () => {
    const owner = signingKey();
    const other = signingKey();
    const from = origin(owner);
    tag(from, 'v2026.10.01', owner);
    const signers = trusting(other);
    const installed = install(from, [owner], signers);
    expect(installed.status).toBe(1);
    expect(installed.stdout).toContain(`Root already trusts the release signers in ${signers}`);
    expect(installed.stdout).toContain(`Refusing v2026.10.01: it is not signed by one of ${signers}`);
    expect(readFileSync(signers, 'utf8')).toBe(signersOf(other));
  });
});

describe('GitHub\'s workflows check a tag against the release before it', () => {
  function stepScript(workflow: string, name: string): string {
    const parsed = parse(readFileSync(join(WORKFLOWS, workflow), 'utf8')) as { jobs: Record<string, { steps: Array<{ name?: string; run?: string }> }> };
    const step = Object.values(parsed.jobs).flatMap((job) => job.steps).find((one) => one.name === name);
    if (!step?.run) throw new Error(`${workflow} has no step "${name}"`);
    return step.run;
  }

  function runStep(dir: string, script: string, env: Record<string, string>) {
    const file = join(scratch('step-'), 'step.sh');
    writeFileSync(file, script);
    return spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', file], {
      cwd: dir, encoding: 'utf8',
      env: { ...process.env, ACT: 'true', GITHUB_ENV: join(dirname(file), 'env'), GITHUB_REPOSITORY_OWNER: 'someone', ...env },
    });
  }

  const RELEASE_STEP = 'The tag was made by npm run release';
  const IMAGE_STEP = 'The tag is signed and names what docker/<name> holds';

  it('release.yml publishes a tag signed by a key the release before it names', () => {
    const owner = signingKey();
    const dir = repo(owner);
    tag(dir, 'v2026.10.01', owner);
    commit(dir, { README: 'y' });
    tag(dir, 'v2026.10.02', owner);
    const ran = runStep(dir, stepScript('release.yml', RELEASE_STEP), { VERSION: 'v2026.10.02' });
    expect(ran.stderr + ran.stdout).not.toContain('::error::');
    expect(ran.status).toBe(0);
  });

  it('release.yml refuses a tag whose own commit adds the key that signed it', () => {
    const owner = signingKey();
    const dir = repo(owner);
    const stranger = strangerAdded(dir, owner);
    tag(dir, 'v2026.10.02', stranger);
    const ran = runStep(dir, stepScript('release.yml', RELEASE_STEP), { VERSION: 'v2026.10.02' });
    expect(ran.status).toBe(1);
    expect(ran.stdout).toContain('::error::v2026.10.02 is not signed by a key the release before it names');
    expect(ran.stderr).toContain(`v2026.10.02 is not signed by a key in v2026.10.01's ${NAMED}`);
  });

  function imageRepo(owner: Key, signers: string): { dir: string; name: string } {
    const dir = repo(owner);
    tag(dir, 'v2026.10.01', owner);
    commit(dir, { 'docker/caddy/Dockerfile': 'FROM scratch\n', [NAMED]: signers });
    const folder = git(dir, 'rev-parse', 'HEAD:docker/caddy').slice(0, 12);
    return { dir, name: `image-caddy-2.10.2-${folder}` };
  }

  it('dependency-image.yml builds an image tag signed by a key the release before it names', () => {
    const owner = signingKey();
    const { dir, name } = imageRepo(owner, signersOf(owner));
    tag(dir, name, owner);
    const ran = runStep(dir, stepScript('dependency-image.yml', IMAGE_STEP), { TAG: name });
    expect(ran.stderr + ran.stdout).not.toContain('::error::');
    expect(ran.status).toBe(0);
  });

  it('dependency-image.yml refuses an image tag signed by a key main added without a signed release', () => {
    const owner = signingKey();
    const stranger = signingKey();
    const { dir, name } = imageRepo(owner, signersOf(stranger));
    tag(dir, name, stranger);
    const ran = runStep(dir, stepScript('dependency-image.yml', IMAGE_STEP), { TAG: name });
    expect(ran.status).toBe(1);
    expect(ran.stdout).toContain(`::error::${name} is not signed by a key the release before it names`);
  });
});
