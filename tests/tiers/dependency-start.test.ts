import { describe, expect, it } from 'vitest';
import { dependencyStarted, startedFrom, startVerdict } from './dependency-start.js';

const REPO = '/repo';
const frame = (path: string) => `    at someFunction (${REPO}/${path}:10:5)`;
const stack = (...paths: string[]) => ['Error', ...paths.map(frame), '    at node:internal/process/task_queues:95:5'].join('\n');

describe('which dependency a started program is', () => {
  it('names the dependencies Koala runs, by program and what it is asked to do', () => {
    expect(dependencyStarted('mongod', ['--replSet', 'rs0'])).toBe('mongod');
    expect(dependencyStarted('temporal', ['server', 'start-dev'])).toBe('temporal server');
    expect(dependencyStarted('minio', ['server', '/data'])).toBe('minio');
    expect(dependencyStarted('gitea', ['web'])).toBe('gitea');
    expect(dependencyStarted('caddy', ['run', '--config', 'x'])).toBe('caddy');
    expect(dependencyStarted('k3s', ['server'])).toBe('k3s server');
    expect(dependencyStarted('headscale', ['serve'])).toBe('headscale');
    expect(dependencyStarted('docker', ['run', '-d', '--name', 'x', 'minio/minio:pinned', 'server'])).toBe('docker run');
    expect(dependencyStarted('docker', ['create', 'caddy:pinned'])).toBe('docker run');
    expect(dependencyStarted('docker', ['compose', '-f', 'a.yml', 'up', '-d'])).toBe('docker compose up');
    expect(dependencyStarted('docker-compose', ['up'])).toBe('docker compose up');
  });

  it('names mongod by its name prefix, so the binary a downloaded build runs as is mongod', () => {
    expect(dependencyStarted('mongod-x64-ubuntu2204-8.0.4', ['--port', '1', '--dbpath', '/x'])).toBe('mongod');
    expect(dependencyStarted('mongodump', [])).toBeUndefined();
  });

  it('leaves alone what starts no dependency: asking, stopping, building, and other programs', () => {
    expect(dependencyStarted('temporal', ['operator', 'namespace', 'list'])).toBeUndefined();
    expect(dependencyStarted('docker', ['inspect', 'x'])).toBeUndefined();
    expect(dependencyStarted('docker', ['rm', '-f', 'x'])).toBeUndefined();
    expect(dependencyStarted('docker', ['compose', 'down'])).toBeUndefined();
    expect(dependencyStarted('k3s', ['kubectl', 'get', 'pods'])).toBeUndefined();
    expect(dependencyStarted('git', ['status'])).toBeUndefined();
  });
});

describe('where a start came from', () => {
  it('is the first frame that is not a guard file or a generic runner, product or test-side as that frame is', () => {
    expect(startedFrom(stack('packages/provision/src/local-commands.ts', 'apps/backend/src/scripts/root-services.ts', 'tests/lib/lab-root.ts'), REPO)).toEqual({ product: 'apps/backend/src/scripts/root-services.ts' });
    expect(startedFrom(stack('apps/backend/src/scripts/root-services.ts', 'tests/lib/lab-root.ts'), REPO)).toEqual({ product: 'apps/backend/src/scripts/root-services.ts' });
  });

  it('sees through the generic runners to the test-side helper that asked them to start it', () => {
    expect(startedFrom(stack('packages/provision/src/local-commands.ts', 'packages/provision/testing/container.ts', 'tests/lib/real-caddy.ts'), REPO)).toEqual({ test: 'packages/provision/testing/container.ts' });
    expect(startedFrom(stack('packages/provision/src/process.ts', 'apps/backend/src/platform/testing/test-mongo.ts'), REPO)).toEqual({ test: 'apps/backend/src/platform/testing/test-mongo.ts' });
    for (const runner of ['commands', 'local-commands', 'process', 'service', 'compose']) {
      expect(startedFrom(stack(`packages/provision/src/${runner}.ts`, 'tests/lib/split-stack.ts'), REPO)).toEqual({ test: 'tests/lib/split-stack.ts' });
    }
    expect(startedFrom(stack('packages/engine-core/src/node-processes.ts', 'packages/provision/src/local-commands.ts', 'packages/provision/src/compose.ts', 'tests/lib/split-stack.ts'), REPO)).toEqual({ test: 'tests/lib/split-stack.ts' });
    expect(startedFrom(stack('packages/engine-core/src/node-processes.ts', 'packages/provision/src/local-commands.ts', 'packages/provision/src/compose.ts', 'apps/backend/src/scripts/root-services.ts', 'tests/lib/lab-root.ts'), REPO)).toEqual({ product: 'apps/backend/src/scripts/root-services.ts' });
    expect(startedFrom(stack('packages/engine-core/src/processes.ts', 'packages/engine-core/src/processes-extra.ts', 'tests/lib/split-stack.ts'), REPO)).toEqual({ test: 'tests/lib/split-stack.ts' });
  });

  it('is the nearest test-side file when no product code is on the way', () => {
    expect(startedFrom(stack('packages/provision/testing/container.ts', 'tests/lib/real-caddy.ts'), REPO)).toEqual({ test: 'packages/provision/testing/container.ts' });
    expect(startedFrom(stack('tests/lib/split-stack.ts', 'tests/browser-live.ts'), REPO)).toEqual({ test: 'tests/lib/split-stack.ts' });
    expect(startedFrom(stack('apps/backend/src/files/minio-step.integration.test.ts'), REPO)).toEqual({ test: 'apps/backend/src/files/minio-step.integration.test.ts' });
  });

  it('skips the guard\'s own frames and anything outside the repo', () => {
    expect(startedFrom(stack('tests/tiers/own-dependencies.ts', 'tests/tiers/guard.ts', 'node_modules/x/index.js', 'tests/lib/split-stack.ts'), REPO)).toEqual({ test: 'tests/lib/split-stack.ts' });
    expect(startedFrom('Error\n    at node:internal/x:1:1', REPO)).toBeUndefined();
  });
});

describe('whether a test may start a dependency itself', () => {
  const baseline = { 'tests/lib/split-stack.ts': ['docker run'], 'packages/provision/testing/container.ts': ['*'] };

  it('lets the product start anything, and a test-side file only what the baseline lists for it', () => {
    expect(startVerdict('mongod', { product: 'packages/provision/src/process.ts' }, baseline)).toBeUndefined();
    expect(startVerdict('docker run', { test: 'tests/lib/split-stack.ts' }, baseline)).toBeUndefined();
    expect(startVerdict('caddy', { test: 'packages/provision/testing/container.ts' }, baseline)).toBeUndefined();
  });

  it('refuses any other start from a test-side file, naming the file, what it started and where to go instead', () => {
    expect(startVerdict('mongod', { test: 'tests/lib/split-stack.ts' }, baseline)).toBe(
      'tests/lib/split-stack.ts starts mongod itself; a test starts a dependency only through the product\'s step for it (packages/provision), and gives the product the step when it has none',
    );
    expect(startVerdict('docker run', { test: 'tests/lib/new-helper.ts' }, baseline)).toMatch(/^tests\/lib\/new-helper\.ts starts docker run itself; /);
  });

  it('refuses a start it cannot place, rather than letting it through', () => {
    expect(startVerdict('mongod', undefined, baseline)).toBe('something with no frame in this repo starts mongod; a test starts a dependency only through the product\'s step for it (packages/provision)');
  });
});
