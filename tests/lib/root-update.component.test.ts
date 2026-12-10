import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { spawnScript } from '../coupling/shell-trace.js';
import { freshPlaces } from './fresh-places.js';

const UPDATE = resolve(import.meta.dirname, '..', '..', 'scripts', 'root-node', 'update.sh');
const PIECES = ['scripts/root-node/harden-host.sh', 'scripts/root-node/k3s.sh', 'scripts/root-node/checks.sh', 'scripts/root-node/units.sh', 'scripts/root-node/root-telemetry.sh', 'scripts/root-node/dns.ts'];
const COMPOSE_CLI = 'temporalio/admin-tools:1.32.2@sha256:4a95866efba29d7e17ab012df5232795e8b0ad0f7d5f9d1ec4df321f7792a754';
const LEFT_CLI = 'temporalio/admin-tools:1.29.0';

const DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$DOCKER_ASKED"
case "$*" in
  *"service=temporal-schema"*) [ -n "$LEFT_SCHEMA" ] && echo "$LEFT_SCHEMA" ;;
  *"service=temporal "*) [ -n "$TEMPORAL_RUNS" ] && echo nowrinkles-temporal-1 ;;
esac
exit 0
`;

describe('root\'s update', () => {
  const place = freshPlaces('koala-update-');

  const git = (repo: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' }).trim();

  const rootWith = (env: string, files: Record<string, string>) => {
    const repo = place();
    git(repo, 'init', '-q');
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, name)), { recursive: true });
      writeFileSync(join(repo, name), body);
    }
    writeFileSync(join(repo, '.gitignore'), '.env\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'what root runs');
    writeFileSync(join(repo, '.env'), env);
    return repo;
  };

  const updating = (repo: string, args: string[], env: Record<string, string> = {}) => {
    const bin = join(place(), 'bin');
    mkdirSync(bin);
    for (const [name, body] of Object.entries({ id: '#!/usr/bin/env bash\necho 0\n', docker: DOCKER })) {
      writeFileSync(join(bin, name), body);
      chmodSync(join(bin, name), 0o755);
    }
    const asked = join(bin, 'docker-asked');
    writeFileSync(asked, '');
    const ran = spawnScript(UPDATE, args, { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, REPO_DIR: repo, RELEASE_SIGNERS: join(bin, 'no-signers'), HCLOUD_TOKEN: '', DOCKER_ASKED: asked, TEMPORAL_RUNS: '', LEFT_SCHEMA: '', ...env } });
    return { ...ran, said: `${ran.stdout}${ran.stderr}`, docker: readFileSync(asked, 'utf8') };
  };

  describe('listing the workflows in flight', () => {
    it('runs the temporal CLI of the admin tools image root\'s Temporal compose file names, whatever schema container an earlier release left', () => {
      const repo = rootWith('', { 'docker-compose.temporal.yml': `services:\n  temporal-schema:\n    image: ${COMPOSE_CLI}\n` });
      const ran = updating(repo, [], { TEMPORAL_RUNS: '1', LEFT_SCHEMA: LEFT_CLI });
      expect(ran.docker, ran.said).toContain(`--entrypoint temporal ${COMPOSE_CLI} workflow list`);
      expect(ran.docker).not.toContain(LEFT_CLI);
      expect(ran.said).toContain('Nothing in flight');
    });

    it('refuses, naming the compose file, when root\'s Temporal runs without it, even with a schema container left', () => {
      const repo = rootWith('', {});
      const ran = updating(repo, [], { TEMPORAL_RUNS: '1', LEFT_SCHEMA: LEFT_CLI });
      expect(ran.status).toBe(1);
      expect(ran.said).toContain(`${repo}/docker-compose.temporal.yml, which names the admin tools image whose temporal CLI lists the workflows in flight, is not there`);
      expect(ran.docker).not.toContain(' run ');
    });
  });

  describe('a release missing a piece root\'s update runs', () => {
    for (const missing of PIECES) {
      it(`is refused before anything changes when it has no ${missing}`, () => {
        const repo = rootWith('CERTIFICATES=internal\nDOMAIN=koala.internal\n', {});
        const running = git(repo, 'rev-parse', 'HEAD');
        git(repo, 'checkout', '-qb', 'candidate');
        for (const piece of PIECES.filter((one) => one !== missing)) {
          mkdirSync(dirname(join(repo, piece)), { recursive: true });
          writeFileSync(join(repo, piece), 'exit 0\n');
        }
        git(repo, 'add', '-A');
        git(repo, 'commit', '-qm', 'the candidate');
        git(repo, 'checkout', '-q', '--detach', running);
        const ran = updating(repo, ['candidate']);
        expect(ran.status, ran.said).toBe(1);
        expect(ran.said).toContain(`Refusing candidate: it has no ${missing}, which root's update runs. Nothing was changed.`);
        expect(git(repo, 'rev-parse', 'HEAD')).toBe(running);
        expect(existsSync(join(repo, missing === PIECES[0] ? PIECES[1]! : PIECES[0]!))).toBe(false);
      });
    }
  });
});
