import { describe, expect, it, vi } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { machineLock, machineManifest, resolveFrom } from './machine-lock.mjs';
import { provenInstallable } from './machine-install.mjs';

const run = promisify(execFile);
const BUNDLER = fileURLToPath(new URL('./bundle-machine.mjs', import.meta.url));
const OWN = { name: 'koala-machine', version: '1.0.0', engines: { node: '>=20' } };
const at = (version, extra = {}) => ({ version, resolved: `https://registry.npmjs.org/x/-/x-${version}.tgz`, integrity: `sha512-${version}`, ...extra });

const repoLock = {
  lockfileVersion: 3,
  packages: {
    '': { name: 'repo', workspaces: ['apps/*'] },
    'apps/agent': { version: '1.0.0', dependencies: { worker: '^1', sdk: '^1', tool: '^1' } },
    'node_modules/agent': { link: true, resolved: 'apps/agent' },
    'node_modules/worker': at('1.2.0', { dev: true, dependencies: { long: '^5', zod: '^3' }, optionalDependencies: { 'native-linux': '1', 'native-darwin': '1' }, peerDependencies: { peerneed: '1', peermaybe: '1' }, peerDependenciesMeta: { peermaybe: { optional: true } } }),
    'node_modules/worker/node_modules/long': at('4.0.0'),
    'node_modules/long': at('5.3.2'),
    'node_modules/zod': at('3.25.0', { dev: true }),
    'node_modules/native-linux': at('1.0.0', { optional: true, os: ['linux'] }),
    'node_modules/native-darwin': at('1.0.0', { optional: true, os: ['darwin'] }),
    'node_modules/peerneed': at('1.0.0', { peer: true }),
    'node_modules/peermaybe': at('1.0.0'),
    'apps/agent/node_modules/sdk': at('1.8.0', { dependencies: { long: '^5' } }),
    'node_modules/sdk': at('0.9.0'),
    'node_modules/tool': at('2.0.0', { dependencies: { native: '1' }, optionalDependencies: { native: '1' } }),
    'node_modules/native': at('1.0.0', { optional: true }),
    'node_modules/unused': at('9.9.9'),
  },
};

describe('the machine agent\'s lockfile, from the repository\'s own', () => {
  it('resolves a package the way node does, from the nearest node_modules up', () => {
    expect(resolveFrom(repoLock.packages, 'apps/agent', 'sdk')).toBe('apps/agent/node_modules/sdk');
    expect(resolveFrom(repoLock.packages, 'apps/agent', 'worker')).toBe('node_modules/worker');
    expect(resolveFrom(repoLock.packages, 'node_modules/worker', 'long')).toBe('node_modules/worker/node_modules/long');
    expect(resolveFrom(repoLock.packages, 'apps/agent/node_modules/sdk', 'long')).toBe('node_modules/long');
    expect(resolveFrom(repoLock.packages, 'node_modules/worker', 'nothing')).toBeUndefined();
  });

  it('keeps exactly the versions the workspace resolves, laid out from the workspace, with nothing it does not need', () => {
    const lock = machineLock(repoLock, 'apps/agent', ['worker', 'sdk', 'tool'], OWN);
    expect(lock.packages['']).toEqual({ name: 'koala-machine', version: '1.0.0', engines: { node: '>=20' }, dependencies: { sdk: '1.8.0', tool: '2.0.0', worker: '1.2.0' } });
    expect(Object.keys(lock.packages)).toEqual([
      '', 'node_modules/long', 'node_modules/native', 'node_modules/native-darwin', 'node_modules/native-linux', 'node_modules/peerneed',
      'node_modules/sdk', 'node_modules/tool', 'node_modules/worker', 'node_modules/worker/node_modules/long', 'node_modules/zod',
    ]);
    expect(lock.packages['node_modules/sdk'].version).toBe('1.8.0');
    expect(lock.packages['node_modules/worker/node_modules/long'].version).toBe('4.0.0');
    expect(lock.packages['node_modules/long'].version).toBe('5.3.2');
  });

  it('drops the repository\'s dev and peer marks, and marks optional only what nothing needs', () => {
    const { packages } = machineLock(repoLock, 'apps/agent', ['worker', 'sdk', 'tool'], OWN);
    expect(packages['node_modules/worker'].dev).toBeUndefined();
    expect(packages['node_modules/zod'].dev).toBeUndefined();
    expect(packages['node_modules/peerneed'].peer).toBeUndefined();
    expect(packages['node_modules/native-linux']).toMatchObject({ optional: true, os: ['linux'] });
    expect(packages['node_modules/native'].optional).toBeUndefined();
    expect(packages['node_modules/peermaybe']).toBeUndefined();
  });

  it('is the same whatever order the repository lists its packages in', () => {
    const reversed = { ...repoLock, packages: Object.fromEntries(Object.entries(repoLock.packages).reverse()) };
    expect(JSON.stringify(machineLock(reversed, 'apps/agent', ['worker', 'sdk', 'tool'], OWN))).toBe(JSON.stringify(machineLock(repoLock, 'apps/agent', ['worker', 'sdk', 'tool'], OWN)));
  });

  it('refuses a package the repository does not have, and a layout it cannot keep', () => {
    expect(() => machineLock(repoLock, 'apps/agent', ['missing'], OWN)).toThrow(/missing, which apps\/agent needs, is not in package-lock.json/);
    const clash = { ...repoLock, packages: { ...repoLock.packages, 'apps/agent/node_modules/zod': at('4.0.0') } };
    expect(() => machineLock(clash, 'apps/agent', ['worker', 'zod'], OWN)).toThrow(/would both be node_modules\/zod/);
  });
});

describe('the machine agent\'s package.json, from the repository\'s own', () => {
  const lock = machineLock({
    ...repoLock,
    packages: { ...repoLock.packages, 'node_modules/@scope/kit': at('1.0.0'), 'apps/agent': { ...repoLock.packages['apps/agent'], dependencies: { ...repoLock.packages['apps/agent'].dependencies, '@scope/kit': '^1' } } },
  }, 'apps/agent', ['worker', 'sdk', 'tool', '@scope/kit'], OWN);
  const manifest = (overrides, declared = {}) => machineManifest({ name: 'repo', dependencies: declared, overrides }, lock, { ...OWN, private: true });

  it('carries the repository\'s overrides of the packages the machine installs, and no others', () => {
    expect(manifest({ 'long@^5': '~5.3.2', zod: '3.25.0', '@scope/kit@^1': '~1.0.0', 'unused@^9': '~9.9.9', '@scope/other': '1.0.0', 'never@^1': '1.0.0' })).toEqual({
      name: 'koala-machine', version: '1.0.0', engines: { node: '>=20' }, private: true,
      dependencies: { '@scope/kit': '1.0.0', sdk: '1.8.0', tool: '2.0.0', worker: '1.2.0' },
      overrides: { 'long@^5': '~5.3.2', zod: '3.25.0', '@scope/kit@^1': '~1.0.0' },
    });
  });

  it('has no overrides when none of the repository\'s reach what the machine installs', () => {
    expect(manifest({ 'unused@^9': '~9.9.9' })).not.toHaveProperty('overrides');
    expect(manifest(undefined)).not.toHaveProperty('overrides');
  });

  it('writes an override that names the repository\'s own declaration as the version it declares, since the machine declares other things', () => {
    expect(manifest({ 'long@^5': '$long' }, { long: '^5.3.0' }).overrides).toEqual({ 'long@^5': '^5.3.0' });
    expect(() => manifest({ 'long@^5': '$long' })).toThrow(/the override long@\^5 names \$long, which the repository's package\.json does not declare/);
  });

  it('refuses an override the machine could not install from the registry, and one nested past a version', () => {
    expect(() => manifest({ long: 'file:./vendor/long' })).toThrow(/the override long is file:\.\/vendor\/long, which is not a version from the registry, so the machine agent cannot install it/);
    expect(() => manifest({ 'long@^5': '$long' }, { long: 'file:./vendor/long' })).toThrow(/the override long@\^5 is file:\.\/vendor\/long/);
    expect(() => manifest({ long: 'github:someone/long' })).toThrow(/the override long is github:someone\/long/);
    expect(manifest({ long: 'npm:@scope/long@^5' }).overrides).toEqual({ long: 'npm:@scope/long@^5' });
    expect(() => manifest({ worker: { long: '5.3.2' } })).toThrow(/the override worker nests overrides, which the machine agent's package\.json does not carry/);
  });
});

describe('the machine agent\'s bundle', () => {
  it('carries no Temporal package of its own, so the engine worker and the agent load each one once, from what the machine installs', async () => {
    const work = mkdtempSync(path.join(os.tmpdir(), 'machine-bundle-'));
    try {
      await run(process.execPath, [BUNDLER, work], { cwd: path.dirname(BUNDLER) });
      const agent = readFileSync(path.join(work, 'machine', 'agent.mjs'), 'utf8');
      const inlined = [...new Set(agent.match(/node_modules\/@temporalio\/[\w-]+/g) ?? [])];
      expect(inlined).toEqual([]);
      const installed = Object.keys(JSON.parse(readFileSync(path.join(work, 'machine', 'package.json'), 'utf8')).dependencies);
      const imported = [...new Set([...agent.matchAll(/from "(@temporalio\/[\w-]+)"/g)].map((found) => found[1]))];
      expect(imported.filter((name) => !installed.includes(name))).toEqual([]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('installs with npm ci from its own lockfile alone, as the machine installs it, with nothing to resolve from the registry', async () => {
    const work = mkdtempSync(path.join(os.tmpdir(), 'machine-bundle-'));
    try {
      await run(process.execPath, [BUNDLER, work], { cwd: path.dirname(BUNDLER) });
      const installed = await run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--dry-run', '--offline', '--cache', path.join(work, 'empty-cache')], { cwd: path.join(work, 'machine') })
        .then(() => 'installed', (failed) => failed.stderr);
      expect(installed).toBe('installed');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('is refused when built, saying why, if npm ci would refuse its package.json against its lockfile, even when built by a silent npm run', async () => {
    const work = mkdtempSync(path.join(os.tmpdir(), 'machine-bundle-'));
    vi.stubEnv('npm_config_loglevel', 'silent');
    try {
      writeFileSync(path.join(work, 'package.json'), `${JSON.stringify({ name: 'koala-machine', version: '1.0.0', dependencies: { long: '5.3.2' } })}\n`);
      writeFileSync(path.join(work, 'package-lock.json'), `${JSON.stringify({ name: 'koala-machine', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'koala-machine', version: '1.0.0' } } })}\n`);
      await expect(provenInstallable(work)).rejects.toThrow(/^the machine agent's bundle would not install with npm ci from its own lockfile: .*long/s);
      expect(readdirSync(work).sort()).toEqual(['package-lock.json', 'package.json']);
    } finally {
      vi.unstubAllEnvs();
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('is proven installable without npm asking its registry whether npm itself has a newer version', async () => {
    const work = mkdtempSync(path.join(os.tmpdir(), 'machine-bundle-'));
    writeFileSync(path.join(work, 'npm'), '#!/bin/sh\necho "$@" > "$(dirname "$0")/asked"\n', { mode: 0o755 });
    vi.stubEnv('PATH', `${work}:${process.env.PATH}`);
    try {
      await provenInstallable(work);
      expect(readFileSync(path.join(work, 'asked'), 'utf8').split(/\s+/)).toContain('--no-update-notifier');
    } finally {
      vi.unstubAllEnvs();
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('is the same bytes however often, wherever and whenever it is built', async () => {
    const work = mkdtempSync(path.join(os.tmpdir(), 'machine-bundle-'));
    try {
      await run(process.execPath, [BUNDLER, path.join(work, 'one')], { cwd: path.dirname(BUNDLER) });
      await new Promise((resolve) => setTimeout(resolve, 1100));
      await run('sh', ['-c', `umask 077 && "${process.execPath}" "${BUNDLER}" "${path.join(work, 'two')}"`], { cwd: os.tmpdir() });
      const one = readFileSync(path.join(work, 'one', 'machine-agent.tgz'));
      const two = readFileSync(path.join(work, 'two', 'machine-agent.tgz'));
      expect(two.equals(one)).toBe(true);
      expect(readFileSync(path.join(work, 'one', 'machine-agent.tgz.sha256'), 'utf8')).toBe(readFileSync(path.join(work, 'two', 'machine-agent.tgz.sha256'), 'utf8'));
      expect([...one.subarray(4, 8)]).toEqual([0, 0, 0, 0]);
      const listed = execFileSync('tar', ['-tvzf', path.join(work, 'one', 'machine-agent.tgz'), '--utc'], { encoding: 'utf8' }).trim().split('\n');
      expect(listed.map((line) => line.split(/\s+/).at(-1))).toEqual(['./', './agent.mjs', './package-lock.json', './package.json']);
      for (const line of listed) {
        expect(line).toMatch(/^[d-]rw[x-]r-[x-]r-[x-] 0\/0 .* 1970-01-01 00:00 /);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
