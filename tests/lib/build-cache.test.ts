import { describe, expect, it } from 'vitest';
import { cachedStep, cacheRecordsIn, cacheReport, chainsOf, sizeIn, supersededSteps, type CacheRecord } from './build-cache.js';

const DOCKERFILE = [
  'FROM node:22 AS tools',
  'RUN apt-get update && \\',
  '    apt-get install curl',
  'FROM node:22 AS deps',
  'ARG VERSION=1',
  'WORKDIR /app',
  'COPY package.json ./',
  'RUN npm ci',
  'FROM deps AS source',
  'COPY --from=tools /tools/ ./bin/',
  'COPY . .',
  '# the image itself',
  'FROM source',
  'ENV NODE_ENV=production',
  'CMD ["backend"]',
].join('\n');

const chain = (...steps: string[]): string => steps.join('\n');
const DEPS = ['WORKDIR /app', 'COPY package.json ./', 'RUN npm ci'];

describe('the chains of steps a Dockerfile builds', () => {
  it('are each stage\'s steps after those of the stage it starts from, without what writes no layer', () => {
    expect([...chainsOf([DOCKERFILE])].sort()).toEqual([
      chain('RUN apt-get update && apt-get install curl'),
      chain('WORKDIR /app'),
      chain('WORKDIR /app', 'COPY package.json ./'),
      chain(...DEPS),
      chain(...DEPS, 'COPY --from=tools /tools/ ./bin/'),
      chain(...DEPS, 'COPY --from=tools /tools/ ./bin/', 'COPY . .'),
    ].sort());
  });

  it('read a cached step from how BuildKit describes it, and nothing from a base image or a file sent to a build', () => {
    expect(cachedStep('[deps  2/18] WORKDIR /app')).toBe('WORKDIR /app');
    expect(cachedStep('mount / from exec /bin/sh -c apt-get update &&     apt-get install curl')).toBe('RUN apt-get update && apt-get install curl');
    expect(cachedStep('[1/2] COPY f /f')).toBe('COPY f /f');
    expect(cachedStep('')).toBeUndefined();
    expect(cachedStep('pulled from docker.io/library/docker:27-cli@sha256:abc')).toBeUndefined();
    expect(cachedStep('local source for context')).toBeUndefined();
  });
});

const record = (id: string, description: string, parent: string | undefined, used: string, more: Partial<CacheRecord> = {}): CacheRecord =>
  ({ id, description, used, inUse: false, size: 10, ...(parent === undefined ? {} : { parent }), ...more });

const base = record('base', '', undefined, '2026-12-27 20:41:38.1 +0000 UTC');
const build = (n: number, used: string, parent = 'npm'): CacheRecord[] => [
  record(`bin${n}`, '[source 1/2] COPY --from=tools /tools/ ./bin/', parent, used),
  record(`src${n}`, '[source 2/2] COPY . .', `bin${n}`, used),
];
const deps = (used: string): CacheRecord[] => [
  record('work', '[deps 2/4] WORKDIR /app', 'base', used),
  record('pkg', '[deps 3/4] COPY package.json ./', 'work', used),
  record('npm', 'mount / from exec /bin/sh -c npm ci', 'pkg', used),
];
const ALL = chainsOf([DOCKERFILE]);
const ids = (records: readonly CacheRecord[]): string[] => records.map((one) => one.id);

describe('which cached steps a newer build replaced', () => {
  it('are those of Koala\'s own Dockerfile a later build of the same step replaced, a child always before what it stands on', () => {
    const chosen = supersededSteps([base, ...deps('2026-12-30 01:00:00 +0000 UTC'), ...build(1, '2026-12-28 01:00:00 +0000 UTC'), ...build(2, '2026-12-30 01:00:00 +0000 UTC')], ALL, ALL);
    expect(ids(chosen.superseded)).toEqual(['src1', 'bin1']);
    expect(ids(chosen.kept).sort()).toEqual(['bin2', 'npm', 'pkg', 'src2', 'work']);
  });

  it('keep the step used last, not the one made last, and everything a kept step stands on', () => {
    const chosen = supersededSteps([
      base, ...deps('2026-12-28 01:00:00 +0000 UTC'),
      record('pkgB', '[deps 3/4] COPY package.json ./', 'work', '2026-12-29 01:00:00 +0000 UTC'),
      record('npmB', 'mount / from exec /bin/sh -c npm ci', 'pkgB', '2026-12-29 01:00:00 +0000 UTC'),
      ...build(1, '2026-12-30 01:00:00.21 +0000 UTC'), ...build(2, '2026-12-30 01:00:00.2 +0000 UTC'),
    ], ALL, ALL);
    expect(ids(chosen.superseded)).toEqual(['src2', 'bin2']);
    expect(ids(chosen.kept)).toEqual(expect.arrayContaining(['npm', 'pkg', 'npmB', 'pkgB']));
  });

  it('take every step of a Dockerfile Koala no longer has, except what the one it has still builds', () => {
    const older = DOCKERFILE.replace('RUN npm ci', 'RUN npm install');
    const chosen = supersededSteps([base, ...deps('2026-12-30 01:00:00 +0000 UTC'), record('old', 'mount / from exec /bin/sh -c npm install', 'pkg', '2026-12-30 02:00:00 +0000 UTC')], chainsOf([DOCKERFILE, older]), ALL);
    expect(ids(chosen.superseded)).toEqual(['old']);
  });

  it('never take a step of another project\'s build, a base image, one a build is using, or one something not taken stands on', () => {
    const theirs = [
      record('theirWork', '[1/3] WORKDIR /app', 'base', '2026-12-01 01:00:00 +0000 UTC'),
      record('theirCopy', '[2/3] COPY setup.py ./', 'theirWork', '2026-12-01 01:00:00 +0000 UTC'),
      record('theirNpm', 'mount / from exec /bin/sh -c npm ci', 'theirCopy', '2026-12-01 01:00:00 +0000 UTC'),
    ];
    const using = [record('binNow', '[source 1/2] COPY --from=tools /tools/ ./bin/', 'npm', '2026-12-02 01:00:00 +0000 UTC'), record('srcNow', '[source 2/2] COPY . .', 'binNow', '2026-12-02 01:00:00 +0000 UTC', { inUse: true })];
    const chosen = supersededSteps([base, ...deps('2026-12-30 01:00:00 +0000 UTC'), ...build(2, '2026-12-30 01:00:00 +0000 UTC'), ...theirs, ...using], ALL, ALL);
    expect(chosen.superseded).toEqual([]);
    expect(ids(chosen.kept)).not.toContain('theirNpm');
    expect(ids(chosen.kept)).not.toContain('base');
  });
});

describe('what Docker lists of its build cache', () => {
  it('is read with each step\'s size, parent and when it was last used, one a build still holds, marked with a star and not used since, as used when it was made', () => {
    expect(cacheRecordsIn(JSON.stringify([
      { ID: 'a*', Parent: '', Description: '', InUse: 'true', CreatedAt: '2026-12-01 20:41:38.2 +0000 UTC', LastUsedAt: '2026-12-27 20:41:38.2 +0000 UTC', Size: '114MB' },
      { ID: 'b*', Parent: 'a', Description: '[1/1] COPY f /f', InUse: 'true', CreatedAt: '2026-12-30 16:33:25.5 +0000 UTC', LastUsedAt: '', Size: '8.31kB' },
    ]))).toEqual([
      { id: 'a', description: '', inUse: true, used: '2026-12-27 20:41:38.2 +0000 UTC', size: 114_000_000 },
      { id: 'b', parent: 'a', description: '[1/1] COPY f /f', inUse: true, used: '2026-12-30 16:33:25.5 +0000 UTC', size: 8310 },
    ]);
    expect(sizeIn('2.52GB')).toBe(2_520_000_000);
    expect(sizeIn('0B')).toBe(0);
    expect(() => sizeIn('a lot')).toThrow('Docker said "a lot" for a size');
  });
});

describe('what the build cache sweep says', () => {
  const GB = 1024 ** 3;
  it('counts what went and what stays with why, and says what of the cache is not Koala\'s to remove', () => {
    expect(cacheReport({ removed: { steps: 149, size: 18 * GB }, refused: { steps: 1, size: GB }, kept: { steps: 29, size: 4 * GB }, others: { steps: 270, size: GB / 2 } }, false)).toEqual([
      'removed 149 cached build steps (18.0 GB): a newer build of Koala\'s image replaced each',
      'not removed 1 cached build step (1.0 GB): Docker still uses it',
      'kept 29 cached build steps (4.0 GB): the next build of Koala\'s image reuses them, so it downloads nothing again',
      'left alone 270 other entries of Docker\'s build cache (512.0 MB): no Dockerfile of Koala\'s image made them',
    ]);
  });

  it('says what it would remove when only asked, and when nothing was replaced', () => {
    expect(cacheReport({ removed: { steps: 1, size: GB }, refused: { steps: 0, size: 0 }, kept: { steps: 0, size: 0 }, others: { steps: 0, size: 0 } }, true)).toEqual(['would remove 1 cached build step (1.0 GB): a newer build of Koala\'s image replaced it']);
    expect(cacheReport({ removed: { steps: 0, size: 0 }, refused: { steps: 0, size: 0 }, kept: { steps: 0, size: 0 }, others: { steps: 0, size: 0 } }, false)).toEqual(['no cached build step was replaced by a newer build']);
  });
});
