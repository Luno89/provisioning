import { describe, expect, it } from 'vitest';
import { bootstrapReads, dockerContext } from './bootstrap-inputs.js';

const IGNORE = '*\n!package.json\n!apps/\n!scripts/\n\n**/node_modules/\n**/*.log\napps/backend/data/\n';

describe('what the image is built from, by its .dockerignore', () => {
  it('keeps what a later rule lets back in and drops what a later rule leaves out, folders by their contents', () => {
    const paths = ['package.json', 'README.md', 'apps/backend/src/a.ts', 'apps/backend/data/x.json', 'apps/frontend/node_modules/m/i.js', 'scripts/b.sh', 'scripts/run.log', 'tests/lib/c.ts', 'docker-compose.mail.yml'];
    expect(dockerContext(IGNORE, paths)).toEqual(['package.json', 'apps/backend/src/a.ts', 'scripts/b.sh']);
  });

  it('keeps everything a .dockerignore leaves alone', () => {
    expect(dockerContext('# nothing\n', ['a', 'b/c'])).toEqual(['a', 'b/c']);
  });
});

describe('the files root\'s bootstrap reads or runs', () => {
  const files: Record<string, string> = {
    'scripts/root-node/bootstrap.sh': [
      'SYSTEM="$(bash "${HERE}/almalinux.sh" /etc/os-release 2>&1)"',
      'bash "${HERE}/packages.sh"',
      'npx tsx apps/backend/src/scripts/seed-all.ts',
      'docker compose -f docker-compose.mail.yml up -d',
      'warn "update it with update.sh"',
    ].join('\n'),
    'scripts/root-node/almalinux.sh': 'echo alma',
    'scripts/root-node/packages.sh': 'bash "$(dirname "$0")/../lib/fetched.sh"',
    'scripts/lib/fetched.sh': 'echo fetched',
    'scripts/root-node/update.sh': 'echo update',
    'apps/backend/src/scripts/seed-all.ts': 'import "../platform/index.js";',
    'apps/backend/src/platform/index.ts': '',
    'apps/backend/src/index.ts': '',
    'apps/backend/src/routes.ts': '',
    'apps/backend/src/worker-host.ts': '',
    'apps/backend/package.json': JSON.stringify({ scripts: { start: 'node --import tsx src/index.ts', 'start:worker': 'node --import tsx src/worker-host.ts', test: 'vitest' } }),
    'apps/frontend/package.json': '{}',
    'apps/frontend/src/App.tsx': '',
    'packages/kit/package.json': '{}',
    'packages/kit/src/k.ts': '',
    'package.json': '{}',
    'package-lock.json': '{}',
    'docker-compose.mail.yml': 'services:\n  mail:\n    volumes:\n      - ./mail/config:/etc/mail:ro,z\n      - ./apps/backend/data/mail:/var/mail\n',
    'docker-compose.headscale.yml': 'services:\n  headscale:\n    volumes:\n      - ./headscale/config:/etc/headscale:ro,z\n',
    'mail/config/main.cf': '',
    'headscale/config/config.yaml': '',
    'Dockerfile': 'FROM node',
    '.dockerignore': '*\n!package.json\n!packages/\n',
    'tests/tiers/fixture-guards/bin/docker': '#!/bin/sh',
    'tests/lib/world-a.ts': '',
    'docs/runbook.md': '',
  };
  const imports: Record<string, string[]> = {
    'apps/backend/src/scripts/seed-all.ts': ['apps/backend/src/scripts/seed-all.ts', 'apps/backend/src/platform/index.ts'],
    'apps/backend/src/index.ts': ['apps/backend/src/index.ts', 'apps/backend/src/routes.ts'],
    'apps/backend/src/worker-host.ts': ['apps/backend/src/worker-host.ts'],
  };
  const reads = bootstrapReads(Object.keys(files), (path) => files[path]!, (entry) => imports[entry] ?? [entry]);

  it('follows what bootstrap.sh runs through the placing, and what the TypeScript it runs imports', () => {
    expect(reads).toEqual(expect.arrayContaining(['scripts/root-node/bootstrap.sh', 'scripts/root-node/almalinux.sh', 'scripts/root-node/packages.sh', 'scripts/lib/fetched.sh', 'apps/backend/src/scripts/seed-all.ts', 'apps/backend/src/platform/index.ts']));
  });

  it('takes the backend root\'s units start, with what it imports, the packages npm ci installs and the frontend npm run build builds', () => {
    expect(reads).toEqual(expect.arrayContaining(['apps/backend/src/index.ts', 'apps/backend/src/routes.ts', 'apps/backend/src/worker-host.ts', 'package.json', 'package-lock.json', 'apps/backend/package.json', 'apps/frontend/package.json', 'packages/kit/package.json', 'apps/frontend/src/App.tsx']));
  });

  it('takes every compose file root\'s services start from, with the files they mount', () => {
    expect(reads).toEqual(expect.arrayContaining(['docker-compose.mail.yml', 'docker-compose.headscale.yml', 'mail/config/main.cf', 'headscale/config/config.yaml']));
  });

  it('takes what the instance image is built from, as the world builds the image of the snapshot\'s commit', () => {
    expect(reads).toEqual(expect.arrayContaining(['Dockerfile', '.dockerignore', 'packages/kit/src/k.ts']));
  });

  it('leaves out what neither bootstrap, root nor the image reads: tests, docs and scripts nothing runs', () => {
    for (const path of ['tests/tiers/fixture-guards/bin/docker', 'tests/lib/world-a.ts', 'docs/runbook.md', 'scripts/root-node/update.sh']) expect(reads).not.toContain(path);
  });
});
