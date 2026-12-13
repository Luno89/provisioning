import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { spawnScript } from '../coupling/shell-trace.js';
import { executable, scratchFolders } from './script-folders.js';

const ROOT_NODE = new URL('../../scripts/root-node/', import.meta.url).pathname;
const RELEASE = 'v2099.01.02';
const scratch = scratchFolders();

const WHICH = 'which() { if [ "$(git -C "$STUB_REPO" rev-parse HEAD)" = "$STUB_NEW" ]; then echo new; else echo previous; fi; }';
const FAILS = 'fails() { local list; if [ "$(which)" = new ]; then list=" ${STUB_FAIL_NEW:-} "; else list=" ${STUB_FAIL_PREVIOUS:-} "; fi; case "$list" in *" $1 "*) return 0 ;; esac; return 1; }';
const stub = (name: string, body: string[]): string => ['#!/usr/bin/env bash', WHICH, FAILS, `ran() { echo "${name}:$1\${2:+ $2}@$(which)" >> "$STUB_DIR/calls"; if fails "$1"; then echo "${name} $1 failed on the $(which) release" >&2; exit 1; fi; }`, ...body, ''].join('\n');

const PATH_STUBS: Record<string, string[]> = {
  id: ['echo 0'],
  sleep: ['exit 0'],
  npm: ['case "$*" in "ci "*) ran install ;; "run build"*) ran build ;; *) ran "npm $*" ;; esac'],
  npx: [
    'case "$*" in',
    '  *root-services.ts*) ran "services-${!#}" ;;',
    '  *seed-all.ts*) ran seed ;;',
    '  *dns.ts*) ran dns ;;',
    '  *root-k3s.ts*) ran root-k3s ;;',
    '  *) ran "npx $*" ;;',
    'esac',
  ],
  systemctl: ['case "$1" in restart) ran "restart-$2" ;; is-active) exit 0 ;; *) ran "systemctl-$1" ;; esac'],
  docker: [
    'case "$*" in',
    '  "ps "*) exit 0 ;;',
    '  *docker-compose.caddy.yml*) ran caddy-up ;;',
    '  *docker-compose.mail.yml*) ran mail-up ;;',
    '  *"caddy reload"*) if fails caddy-reload; then echo "${STUB_CADDY_SAID:-Error: adapting config using caddyfile: unrecognized directive}" >&2; exit 1; fi; echo "docker:caddy-reload@$(which)" >> "$STUB_DIR/calls" ;;',
    '  *"apikeys list"*) echo "${STUB_APIKEYS:-[]}" ;;',
    '  *"apikeys create"*) ran apikey-create; echo "hskey-api-NEWNEWNEWNEW-newsecret" ;;',
    '  *"apikeys expire"*) ran apikey-expire "$7" ;;',
    '  "tag "*) ran tag "$3" ;;',
    '  "push "*) ran push "${!#}" ;;',
    '  *) ran "docker $*" ;;',
    'esac',
  ],
  ss: ['args="$*"; port="${args##*:}"; port="${port%% )}"; for entry in ${STUB_LISTENING:-}; do [ "${entry%%=*}" = "$port" ] && echo "LISTEN 0 4096 ${entry#*=} 0.0.0.0:*"; done; exit 0'],
  curl: [
    'case "$*" in',
    '  *tags/list*) [ -n "${STUB_PUBLISHED:-}" ] && echo "{\\"name\\":\\"nowrinkles/app\\",\\"tags\\":[\\"${STUB_PUBLISHED}\\"]}" ;;',
    '  *manifests*) printf "HTTP/1.1 200 OK\\r\\nDocker-Content-Digest: sha256:%s\\r\\n\\r\\n" "${STUB_DIGEST:-1111111111111111111111111111111111111111111111111111111111111111}" ;;',
    '  *) exit 7 ;;',
    'esac',
  ],
};

const BESIDE_STUBS: Record<string, string[]> = {
  'lab.sh': ['echo "${STUB_LAB:-0}"'],
  'root-tls.sh': ['exit 0'],
  'root-ready.sh': ['wait_for_root_running() { local n; n=$(( $(cat "$STUB_DIR/waited" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$STUB_DIR/waited"; echo "ready:$(which)" >> "$STUB_DIR/calls"; ! fails ready; }'],
  'cdktf-bindings.sh': ['ran bindings'],
  'verify-release.sh': ['case "$1" in tag) ran verify-tag "$3"; git -C "$2" rev-parse "refs/tags/$3^{commit}" ;; image) ran verify-image "$2 $3"; echo "ghcr.io/luno89/nowrinkles/app@sha256:2222222222222222222222222222222222222222222222222222222222222222" ;; esac'],
};

const REPO_STUBS: Record<string, string[]> = {
  'harden-host.sh': ['ran harden'],
  'checks.sh': ['ran checks'],
  'units.sh': ['ran units'],
  'k3s.sh': ['ran k3s'],
  'root-telemetry.sh': ['ran telemetry'],
};

interface Root { repo: string; beside: string; stubs: string; previous: string; next: string }

const git = (repo: string, ...args: string[]): string => {
  const ran = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { encoding: 'utf8' });
  if (ran.status !== 0) throw new Error(`git ${args.join(' ')}: ${ran.stderr}`);
  return ran.stdout.trim();
};

function freshRoot(): Root {
  const repo = scratch('root-update-repo-');
  const beside = scratch('root-update-beside-');
  const stubs = scratch('root-update-stubs-');
  for (const [name, body] of Object.entries(PATH_STUBS)) executable(join(stubs, name), stub(name, body));
  copyFileSync(join(ROOT_NODE, 'update.sh'), join(beside, 'update.sh'));
  for (const [name, body] of Object.entries(BESIDE_STUBS)) executable(join(beside, name), name === 'root-ready.sh' ? [WHICH, FAILS, ...body, ''].join('\n') : stub(name, body));
  writeFileSync(join(beside, 'ready-verdict.ts'), '');
  git(repo, 'init', '-q');
  mkdirSync(join(repo, 'scripts/root-node'), { recursive: true });
  mkdirSync(join(repo, 'apps/backend/src/scripts'), { recursive: true });
  writeFileSync(join(repo, 'apps/backend/src/scripts/root-k3s.ts'), '');
  for (const [name, body] of Object.entries(REPO_STUBS)) executable(join(repo, 'scripts/root-node', name), stub(name, body));
  writeFileSync(join(repo, 'scripts/root-node/root-settings.sh'), 'ensure_root_settings() { return 0; }\n');
  copyFileSync(join(ROOT_NODE, 'listening.sh'), join(beside, 'listening.sh'));
  copyFileSync(join(ROOT_NODE, 'headscale-key.sh'), join(beside, 'headscale-key.sh'));
  executable(join(repo, 'scripts/root-node/dns.ts'), '');
  writeFileSync(join(repo, 'scripts/fix-dnd-kit-hoisting.js'), '');
  writeFileSync(join(repo, '.gitignore'), '.env\napps/backend/.env\n');
  writeFileSync(join(repo, 'release.txt'), 'previous\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'previous');
  const previous = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(repo, 'release.txt'), 'next\n');
  git(repo, 'commit', '-qam', 'next');
  const next = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'tag', '-a', RELEASE, '-m', RELEASE);
  git(repo, 'checkout', '-q', '--detach', previous);
  writeFileSync(join(repo, '.env'), 'CERTIFICATES=acme\nDOMAIN=root.example\nINGRESS_DOMAIN=people.example\nREGISTRY_MESH_BIND=100.64.0.1\n', { mode: 0o600 });
  writeFileSync(join(repo, 'apps/backend/.env'), `PUBLIC_URL=https://app.root.example\nINSTANCE_IMAGE_TAG=${previous.slice(0, 12)}\nINSTANCE_IMAGE_DIGEST=sha256:0000\n`, { mode: 0o600 });
  return { repo, beside, stubs, previous, next };
}

interface Updated { status: number | null; out: string; calls: string[]; backendEnv: string; head: string }

function update(root: Root, env: Record<string, string> = {}): Updated {
  const ran = spawnScript(join(root.beside, 'update.sh'), [RELEASE], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${root.stubs}:${process.env.PATH}`, STUB_DIR: root.stubs, STUB_REPO: root.repo, STUB_NEW: root.next, REPO_DIR: root.repo, RELEASE_SIGNERS: join(root.stubs, 'signers'), COSIGN: 'cosign', ...env },
  });
  const calls = existsSync(join(root.stubs, 'calls')) ? readFileSync(join(root.stubs, 'calls'), 'utf8').trim().split('\n') : [];
  return { status: ran.status, out: `${ran.stdout}${ran.stderr}`, calls, backendEnv: readFileSync(join(root.repo, 'apps/backend/.env'), 'utf8'), head: git(root.repo, 'rev-parse', 'HEAD') };
}

describe('update.sh moving root onto a signed release', () => {
  it('moves onto the release when every step passes, and restarts once', () => {
    const root = freshRoot();
    const ran = update(root);
    expect(ran.status, ran.out).toBe(0);
    expect(ran.head).toBe(root.next);
    expect(ran.calls.filter((call) => call.startsWith('systemctl:restart'))).toEqual(['systemctl:restart-nowrinkles@new']);
  });

  it('checks the attestation of the release\'s image even when root\'s registry already holds its tag, and publishes the image it checked', () => {
    const root = freshRoot();
    const ran = update(root, { STUB_PUBLISHED: root.next.slice(0, 12) });
    expect(ran.status, ran.out).toBe(0);
    expect(ran.calls).toContain(`verify-release.sh:verify-image ${RELEASE} ${root.next}@new`);
    expect(ran.calls).toContain(`docker:push 127.0.0.1:5000/nowrinkles/app:${root.next.slice(0, 12)}@new`);
    expect(ran.backendEnv).toContain(`INSTANCE_IMAGE_TAG=${root.next.slice(0, 12)}`);
  });

  it('refuses the release, and moves root back before restarting, when a port only root\'s own processes use answers beyond loopback', () => {
    const root = freshRoot();
    const ran = update(root, { STUB_LISTENING: '5000=127.0.0.1:5000 5000=0.0.0.0:5000 5001=100.64.0.1:5001' });
    expect(ran.status).toBe(1);
    expect(ran.out).toContain('port 5000 is listening beyond 127.0.0.1');
    expect(ran.head).toBe(root.previous);
    expect(ran.calls).not.toContain('systemctl:restart-nowrinkles@new');
  });

  it('takes the release when root\'s services listen on loopback and the registry machines read on root\'s mesh address', () => {
    const root = freshRoot();
    const ran = update(root, { STUB_LISTENING: '5000=127.0.0.1:5000 7233=127.0.0.1:7233 5001=100.64.0.1:5001' });
    expect(ran.status, ran.out).toBe(0);
  });

  const expiring = (days: number) => JSON.stringify([{ id: 7, prefix: 'hskey-api-OLDOLDOLDOLD-***', expiration: { seconds: Math.floor(Date.now() / 1000) + days * 86_400 } }]);
  const withKey = (root: Root): void => writeFileSync(join(root.repo, 'apps/backend/.env'), `${readFileSync(join(root.repo, 'apps/backend/.env'), 'utf8')}HEADSCALE_API_KEY=hskey-api-OLDOLDOLDOLD-oldsecret\n`, { mode: 0o600 });

  it('renews root\'s Headscale key before restarting onto the release when fewer than 30 of its days are left, and expires the old one only once root says it is ready', () => {
    const root = freshRoot();
    withKey(root);
    const ran = update(root, { STUB_APIKEYS: expiring(10) });
    expect(ran.status, ran.out).toBe(0);
    const at = (call: string) => ran.calls.indexOf(call);
    expect(at('docker:apikey-create@new')).toBeGreaterThan(-1);
    expect(at('docker:apikey-create@new')).toBeLessThan(at('systemctl:restart-nowrinkles@new'));
    expect(at('docker:apikey-expire 7@new')).toBeGreaterThan(at('ready:new'));
    expect(ran.backendEnv).toContain('HEADSCALE_API_KEY=hskey-api-NEWNEWNEWNEW-newsecret');
    expect(ran.out).not.toContain('newsecret');
  });

  it('keeps root\'s Headscale key while more than 30 of its 90 days are left', () => {
    const root = freshRoot();
    withKey(root);
    const ran = update(root, { STUB_APIKEYS: expiring(60) });
    expect(ran.status, ran.out).toBe(0);
    expect(ran.calls.filter((call) => call.startsWith('docker:apikey'))).toEqual([]);
    expect(ran.backendEnv).toContain('HEADSCALE_API_KEY=hskey-api-OLDOLDOLDOLD-oldsecret');
  });

  it('leaves the old Headscale key working when root does not come back ready and moves back', () => {
    const root = freshRoot();
    withKey(root);
    const ran = update(root, { STUB_APIKEYS: expiring(10), STUB_FAIL_NEW: 'ready' });
    expect(ran.status).toBe(1);
    expect(ran.calls.filter((call) => call.startsWith('docker:apikey-expire'))).toEqual([]);
  });

  it('renews root\'s Headscale key, restarting for it, when root is already on the release named and has nothing else to do', () => {
    const root = freshRoot();
    expect(update(root, { STUB_APIKEYS: expiring(60) }).status).toBe(0);
    rmSync(join(root.stubs, 'calls'));
    withKey(root);
    const ran = update(root, { STUB_APIKEYS: expiring(10), STUB_PUBLISHED: root.next.slice(0, 12) });
    expect(ran.status, ran.out).toBe(0);
    expect(ran.calls.filter((call) => /apikey|restart|ready/.test(call))).toEqual(['docker:apikey-create@new', 'systemctl:restart-nowrinkles@new', 'ready:new', 'docker:apikey-expire 7@new']);
  });

  it('refuses the release, and moves root back, when the image under its tag in root\'s registry carries no attestation', () => {
    const root = freshRoot();
    const ran = update(root, { STUB_PUBLISHED: root.next.slice(0, 12), STUB_FAIL_NEW: `verify-image` });
    expect(ran.status).toBe(1);
    expect(ran.head).toBe(root.previous);
    expect(ran.calls.some((call) => call.startsWith('docker:push'))).toBe(false);
  });
});

describe('update.sh rolling root back', () => {
  const restarts = (ran: Updated): string[] => ran.calls.filter((call) => call.startsWith('systemctl:restart'));

  it('rolls back, never leaving the new release checked out, when the new release\'s bindings cannot be made', () => {
    const root = freshRoot();
    const ran = update(root, { STUB_FAIL_NEW: 'bindings' });
    expect(ran.status).toBe(1);
    expect(ran.head).toBe(root.previous);
    expect(ran.calls).toContain('npm:build@previous');
    expect(restarts(ran)).toEqual([]);
  });

  it('stops, saying the previous release is checked out but not built and that nothing was restarted, when the previous release does not build again', () => {
    const root = freshRoot();
    const ran = update(root, { STUB_FAIL_NEW: 'checks', STUB_FAIL_PREVIOUS: 'build' });
    expect(ran.status).toBe(1);
    expect(ran.head).toBe(root.previous);
    expect(ran.out).toMatch(/is checked out but not built/);
    expect(restarts(ran)).toEqual([]);
  });

  it('stops before building, saying what the checkout holds, when the previous release\'s bindings cannot be made', () => {
    const root = freshRoot();
    const ran = update(root, { STUB_FAIL_NEW: 'checks', STUB_FAIL_PREVIOUS: 'bindings' });
    expect(ran.status).toBe(1);
    expect(ran.out).toMatch(/is checked out but not built/);
    expect(ran.calls).not.toContain('npm:build@previous');
    expect(restarts(ran)).toEqual([]);
  });

  it('fails the update and rolls back when the catalogues do not seed, never restarting onto a half-seeded release', () => {
    const root = freshRoot();
    const ran = update(root, { STUB_FAIL_NEW: 'seed' });
    expect(ran.status).toBe(1);
    expect(ran.head).toBe(root.previous);
    expect(ran.out).toMatch(/catalogues did not seed/);
    expect(ran.out).toMatch(/Mongo keeps what .+'s seeding and migrations wrote/);
    expect(restarts(ran)).toEqual([]);
  });

  it('fails the update and rolls back when Caddy refuses the new Caddyfile, saying what Caddy said', () => {
    const root = freshRoot();
    const ran = update(root, { STUB_FAIL_NEW: 'caddy-reload', STUB_CADDY_SAID: 'Error: adapting config using caddyfile: unrecognized directive: tls_bogus' });
    expect(ran.status).toBe(1);
    expect(ran.head).toBe(root.previous);
    expect(ran.out).toContain('Caddy did not take the new Caddyfile: Error: adapting config using caddyfile: unrecognized directive: tls_bogus');
    expect(ran.calls).toContain('docker:caddy-reload@previous');
    expect(restarts(ran)).toEqual([]);
  });

  it('puts back, from the previous release, every piece the update changed, restarts on it, and says it rolled back when root did not come back ready', () => {
    const root = freshRoot();
    const ran = update(root, { STUB_FAIL_NEW: 'ready' });
    expect(ran.status).toBe(1);
    expect(ran.head).toBe(root.previous);
    const back = ran.calls.slice(ran.calls.indexOf('ready:new') + 1);
    expect(back).toEqual([
      'cdktf-bindings.sh:bindings@previous',
      'npm:install@previous',
      'npm:build@previous',
      'harden-host.sh:harden@previous',
      'k3s.sh:k3s@previous',
      'npx:root-k3s@previous',
      'npx:seed@previous',
      'units.sh:units@previous',
      'npx:dns@previous',
      'docker:caddy-up@previous',
      'docker:caddy-reload@previous',
      'npx:services-temporal@previous',
      'npx:services-mongo@previous',
      'npx:services-registry@previous',
      'root-telemetry.sh:telemetry@previous',
      'docker:mail-up@previous',
      'systemctl:restart-nowrinkles@previous',
      'ready:previous',
    ]);
    expect(ran.backendEnv).toContain(`INSTANCE_IMAGE_TAG=${root.previous.slice(0, 12)}`);
    expect(ran.out).toMatch(/Rolled back to/);
  });

  it('carries on putting back the other pieces when one cannot be, then names each one left on the new release', () => {
    const root = freshRoot();
    const ran = update(root, { STUB_FAIL_NEW: 'ready', STUB_FAIL_PREVIOUS: 'services-temporal k3s' });
    expect(ran.status).toBe(1);
    expect(ran.calls).toContain('npx:services-mongo@previous');
    expect(ran.calls).toContain('systemctl:restart-nowrinkles@previous');
    expect(ran.out).toMatch(/left as the new release made them: .*root's k3s.*Temporal/s);
  });

  it('says root is not ready on the previous release either, when it does not come back after the rollback', () => {
    const root = freshRoot();
    const ran = update(root, { STUB_FAIL_NEW: 'ready', STUB_FAIL_PREVIOUS: 'ready' });
    expect(ran.status).toBe(1);
    expect(ran.out).toMatch(/root did not say it is ready on the previous release either/);
  });
});
