import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bootstrapInputsOf } from './bootstrap-inputs.js';

const REPO = resolve(import.meta.dirname, '..', '..');
const HEAD = execFileSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

describe('the files of this repository root\'s bootstrap reads, each with its content hash at the commit', () => {
  const files = bootstrapInputsOf(REPO, HEAD);
  const blobOf = (path: string): string => execFileSync('git', ['-C', REPO, 'rev-parse', `${HEAD}:${path}`], { encoding: 'utf8' }).trim();

  it('holds bootstrap.sh and what it runs, the TypeScript steps it runs with what they import, and the services\' compose files and mounts', () => {
    for (const path of [
      'scripts/root-node/bootstrap.sh', 'scripts/root-node/almalinux.sh', 'scripts/root-node/lab.sh', 'scripts/root-node/packages.sh', 'scripts/root-node/units.sh',
      'scripts/root-node/root-telemetry.sh', 'scripts/root-node/release-signers', 'scripts/fix-dnd-kit-hoisting.js', 'bin/k3d',
      'apps/backend/src/scripts/root-services.ts', 'apps/backend/src/scripts/seed-all.ts', 'scripts/root-node/dns.ts', 'scripts/root-node/root-env.ts',
      'docker-compose.temporal.yml', 'docker-compose.headscale.yml', 'docker-compose.mailpit.yml', 'Caddyfile', 'headscale/config/config.yaml', 'charts/instance/files/mongo-start.sh',
    ]) expect(files[path], path).toBe(blobOf(path));
  });

  it('holds what root runs once started and what its instance image is built from', () => {
    for (const path of ['apps/backend/src/index.ts', 'apps/backend/src/worker-host.ts', 'apps/frontend/src/main.tsx', 'apps/local-agent/package.json', 'package-lock.json', 'Dockerfile', 'dependencies.pins.json']) expect(files[path], path).toBe(blobOf(path));
  });

  it('leaves out the tests and the docs, which neither root nor its image reads', () => {
    const outside = Object.keys(files).filter((path) => path.startsWith('tests/') || path.startsWith('docs/'));
    expect(outside).toEqual([]);
  });

  it('refuses a commit the checkout is not at, as the files are found in the checkout', () => {
    const parent = execFileSync('git', ['-C', REPO, 'rev-parse', 'HEAD~1'], { encoding: 'utf8' }).trim();
    expect(() => bootstrapInputsOf(REPO, parent)).toThrow(`what root's bootstrap reads is found in the checkout at ${REPO}, which is at ${HEAD.slice(0, 12)}, not ${parent.slice(0, 12)}, the commit under test`);
  });
});
