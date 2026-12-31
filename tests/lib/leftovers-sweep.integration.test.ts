import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { builtImage, imageBuildArgs } from './app-image.js';
import { cacheRecords, chainsOf, forgetSteps, supersededSteps } from './build-cache.js';
import { freshPlaces } from './fresh-places.js';
import { sweepLeftovers, type SweptLeftovers } from './leftovers-sweep.js';
import { dockerSaid, said } from './processes.js';

const aPlace = freshPlaces('leftovers-sweep-');
const dockerfiles: string[] = [];
const images: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const image of images.splice(0)) await dockerSaid('image', 'rm', image);
  await forgetSteps(supersededSteps(await cacheRecords(), chainsOf(dockerfiles.splice(0)), new Set()).superseded);
});

async function aRepo(): Promise<{ repo: string; own: string }> {
  const [repo, own] = [aPlace(), randomUUID().slice(0, 8)];
  const dockerfile = `FROM scratch\nCOPY ${own} /${own}\n`;
  dockerfiles.push(dockerfile);
  writeFileSync(join(repo, 'Dockerfile'), dockerfile);
  writeFileSync(join(repo, '.dockerignore'), '');
  writeFileSync(join(repo, own), 'first');
  const git = (...args: string[]): Promise<string> => said('git', '-C', repo, '-c', 'user.email=l@s', '-c', 'user.name=l', ...args);
  await git('init', '-q', '-b', 'main');
  await git('add', '-A');
  await git('commit', '-qm', 'an image');
  return { repo, own };
}

describe('an image built the one way Koala builds its own', () => {
  it('is refused where there is no room, and once built leaves no step of the build before it', async () => {
    const { repo, own } = await aRepo();
    const image = `koala-leftovers-test-${own}:1`;
    const told: string[] = [];
    const steps = async (): Promise<number> => (await cacheRecords()).filter((one) => one.description.includes(own)).length;
    const build = (room: () => Promise<void>): Promise<void> => builtImage(repo, image, repo, imageBuildArgs('a-test-label', own), (line) => told.push(line), room);

    await expect(build(async () => { throw new Error('only 1.0 GB is free'); })).rejects.toThrow('only 1.0 GB is free');
    expect(await steps()).toBe(0);

    images.push(image);
    await build(async () => undefined);
    writeFileSync(join(repo, own), 'second');
    await build(async () => undefined);

    expect(await steps()).toBe(1);
    expect(told.some((line) => line.startsWith('removed 1 cached build step '))).toBe(true);
    expect(await dockerSaid('image', 'inspect', '-f', '{{index .Config.Labels "a-test-label"}}', image)).toBe(own);
  });
});

async function askedOnly(): Promise<{ cache: string; swept: SweptLeftovers }> {
  const { repo, own } = await aRepo();
  const cache = join(repo, 'tests', '.vm-cache');
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, 'root-base-0123456789abcdef.qcow2'), own);
  return { cache, swept: await sweepLeftovers(repo, true, { writer: `koala-no-registry-${own}`, repository: 'nowrinkles/app' }) };
}

describe('the whole sweep, asked only what it would do', () => {
  it('speaks of every place Koala leaves things in and removes nothing from any', async () => {
    const { cache, swept: { lines, unswept } } = await askedOnly();

    expect(unswept, lines.join('\n')).toEqual(['the VM disks Koala made here']);
    expect(lines.some((line) => /Koala built (it )?here/.test(line))).toBe(true);
    expect(lines.some((line) => /cached build step/.test(line))).toBe(true);
    expect(lines.some((line) => /^no dev stack's registry/.test(line))).toBe(true);
    expect(lines.some((line) => /gone test run/.test(line))).toBe(true);
    expect(lines.filter((line) => line.startsWith('removed'))).toEqual([]);
    expect(readdirSync(cache)).toEqual(['root-base-0123456789abcdef.qcow2']);
  });

  it('leaves no part out because another program removed a container of its own while Docker was listing what is here', async () => {
    const [real, bin, met] = [await said('sh', '-c', 'command -v docker'), aPlace(), aPlace()];
    const vanished = `Error response from daemon: failed to retrieve container list: rw layer snapshot not found for container ${'f'.repeat(64)}`;
    writeFileSync(join(bin, 'docker'), `#!/bin/sh
if [ "$1 $2" = "system df" ] && mkdir "${met}/$(printf %s "$*" | cksum | cut -d ' ' -f 1)" 2>/dev/null; then echo '${vanished}' >&2; exit 1; fi
exec '${real}' "$@"
`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);

    const { swept: { lines, unswept } } = await askedOnly();

    expect(unswept, lines.join('\n')).toEqual(['the VM disks Koala made here']);
    expect(readdirSync(met)).toHaveLength(3);
  });
});
