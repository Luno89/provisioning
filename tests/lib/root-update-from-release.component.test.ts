import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { excerptEnv } from '../coupling/shell-trace.js';
import { executable, scratchFolders } from './script-folders.js';

const REPO = resolve(import.meta.dirname, '..', '..');
const FIRST_ROOTS_RUN = 'v2026.12.18';
const HEADSCALE_CONFIG = 'headscale/config/config.yaml';
const HEADSCALE_COMPOSE = 'docker-compose.headscale.yml';
const RELAY = 'scripts/headscale-relay.sh';
const MESH = 'mesh.root.example';
const scratch = scratchFolders();

const git = (repo: string, ...args: string[]): string =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

interface Root { repo: string; beside: string; next: string }

function rootOnTheFirstRelease(): Root {
  const repo = join(scratch('root-from-release-'), 'repo');
  const beside = scratch('root-from-release-update-');
  execFileSync('git', ['clone', '-q', '--shared', '--no-checkout', REPO, repo]);
  git(repo, 'checkout', '-q', '--detach', git(REPO, 'rev-parse', 'HEAD'));
  const underTest = [HEADSCALE_CONFIG, HEADSCALE_COMPOSE, RELAY];
  for (const file of underTest) copyFileSync(join(REPO, file), join(repo, file));
  git(repo, 'add', ...underTest);
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'the release under test');
  const next = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '--detach', FIRST_ROOTS_RUN);
  const bootstrapped = spawnSync('bash', ['-c', `. scripts/root-node/bootstrap.sh; set -euo pipefail; COMPOSE_ENV="$REPO_DIR/.env"; MONGO_ROOT_PASSWORD=x; compose_settings; headscale_settings`], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, REPO_DIR: repo, DOMAIN: 'root.example', MESH_DOMAIN: MESH, INGRESS_DOMAIN: 'people.example' },
  });
  if (bootstrapped.status !== 0) throw new Error(`${FIRST_ROOTS_RUN}'s bootstrap did not set Headscale: ${bootstrapped.stdout}${bootstrapped.stderr}`);
  copyFileSync(join(repo, 'scripts/root-node/update.sh'), join(beside, 'update.sh'));
  executable(join(beside, 'bindings.sh'), '#!/usr/bin/env bash\nexit 0\n');
  return { repo, beside, next };
}

const movedByItsOwnUpdate = (root: Root, ref: string) => spawnSync('bash', ['-c', `. "${root.beside}/update.sh"; set -euo pipefail; BINDINGS="${root.beside}/bindings.sh"; REF="$1"; previous_release; check_out_release`, 'update', ref], {
  cwd: root.repo, encoding: 'utf8', env: { ...process.env, REPO_DIR: root.repo },
});

const headscaleSettings = (root: Root): string => readFileSync(join(root.repo, HEADSCALE_CONFIG), 'utf8');

const headscaleEnv = (root: Root): Record<string, string | null> => {
  const shown = execFileSync(join(REPO, 'bin/docker-compose'), ['-f', join(root.repo, HEADSCALE_COMPOSE), 'config', '--format', 'json'], { cwd: root.repo, encoding: 'utf8' });
  return (JSON.parse(shown) as { services: { headscale: { environment?: Record<string, string | null> } } }).services.headscale.environment ?? {};
};

describe(`a root ${FIRST_ROOTS_RUN}'s bootstrap installed, whose checkout holds the Headscale settings that bootstrap wrote into a tracked file`, () => {
  it('moves onto this release with the update script it already runs, its mesh address and Tailscale\'s public relays kept', () => {
    const root = rootOnTheFirstRelease();
    const before = headscaleSettings(root);
    expect(before).toContain(`server_url: https://${MESH}`);
    const moved = movedByItsOwnUpdate(root, root.next);
    expect(moved.status, `${moved.stdout}${moved.stderr}\n${HEADSCALE_CONFIG} must stay as ${FIRST_ROOTS_RUN} had it, since roots out there have edited it: give Headscale a new setting in ${HEADSCALE_COMPOSE}'s environment instead`).toBe(0);
    expect(git(root.repo, 'rev-parse', 'HEAD')).toBe(root.next);
    const after = headscaleSettings(root);
    expect(after).toBe(before);
    expect(after).toContain('- https://controlplane.tailscale.com/derpmap/default');
    expect(after).toMatch(/server:\n {4}enabled: false/);
  });

  it('gives a Headscale started again from this release the same mesh address, and no relay setting of a computer with no internet', () => {
    const root = rootOnTheFirstRelease();
    expect(movedByItsOwnUpdate(root, root.next).status).toBe(0);
    const env = headscaleEnv(root);
    expect(env['HEADSCALE_SERVER_URL']).toBe(`https://${MESH}`);
    expect(Object.entries(env).filter(([name, value]) => name.startsWith('HEADSCALE_DERP') && value !== null)).toEqual([]);
  });

  it('moves back to the release it ran before with those settings as they were', () => {
    const root = rootOnTheFirstRelease();
    const before = headscaleSettings(root);
    expect(movedByItsOwnUpdate(root, root.next).status).toBe(0);
    expect(movedByItsOwnUpdate(root, FIRST_ROOTS_RUN).status).toBe(0);
    expect(git(root.repo, 'rev-parse', 'HEAD')).toBe(git(root.repo, 'rev-parse', `${FIRST_ROOTS_RUN}^{commit}`));
    expect(headscaleSettings(root)).toBe(before);
  });
});

describe('a root this release\'s bootstrap installs', () => {
  it('keeps its checkout exactly as the release has it, so no later release is refused over a file bootstrap edited', () => {
    const root = rootOnTheFirstRelease();
    git(root.repo, 'checkout', '-q', '--force', '--detach', root.next);
    writeFileSync(join(root.repo, '.env'), '');
    const ran = spawnSync('bash', ['-c', `. "${REPO}/scripts/root-node/bootstrap.sh"; set -euo pipefail; COMPOSE_ENV="$REPO_DIR/.env"; ENV_FILE="$REPO_DIR/apps/backend/.env"; platform_keys; compose_settings; headscale_settings`], {
      cwd: root.repo, encoding: 'utf8', env: { ...process.env, REPO_DIR: root.repo, DOMAIN: 'root.example', MESH_DOMAIN: MESH, INGRESS_DOMAIN: 'people.example', ...excerptEnv() },
    });
    expect(ran.status, `${ran.stdout}${ran.stderr}`).toBe(0);
    expect(git(root.repo, 'status', '--porcelain')).toBe('');
    expect(headscaleEnv(root)['HEADSCALE_SERVER_URL']).toBe(`https://${MESH}`);
  });
});
