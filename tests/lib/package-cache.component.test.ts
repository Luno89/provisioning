import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';
import { packageCache, type PackageManager } from './package-cache.js';

const folder = freshPlaces('package-cache-');
const IMAGE = 'fedora:44@sha256:15da97ed9aa94dd3d92c3925eb89520f6c80e07ea7ee24cba848d1f8b6912b3e';

const managerIn = (place: string): PackageManager => ({
  caches: [join(place, 'archives'), join(place, 'lists')],
  keeps: `touch ${join(place, 'kept')}`,
});

const prepared = (place: string, madeFor: string): void => {
  execFileSync('bash', ['-c', packageCache(IMAGE, managerIn(place), madeFor, place).prepared]);
};

const downloaded = (place: string): void => {
  for (const cache of managerIn(place).caches) {
    mkdirSync(join(cache, 'partial'), { recursive: true });
    writeFileSync(join(cache, 'partial', 'qemu.rpm'), 'downloaded');
  }
};

const left = (place: string): string[][] => managerIn(place).caches.map((cache) => readdirSync(cache, { recursive: true }).map(String).filter((name) => !name.startsWith('.')).sort());

describe('a package cache made ready in a fresh computer', () => {
  it('keeps what earlier runs downloaded while the setup that downloaded it is the same', () => {
    const place = folder();
    for (const cache of managerIn(place).caches) mkdirSync(cache);
    prepared(place, 'setup-a');
    downloaded(place);
    prepared(place, 'setup-a');
    expect(left(place)).toEqual([['partial', 'partial/qemu.rpm'], ['partial', 'partial/qemu.rpm']]);
  });

  it('starts empty once setup changed, so no package list from before it is installed from', () => {
    const place = folder();
    for (const cache of managerIn(place).caches) mkdirSync(cache);
    prepared(place, 'setup-a');
    downloaded(place);
    prepared(place, 'setup-b');
    expect(left(place)).toEqual([[], []]);
    downloaded(place);
    prepared(place, 'setup-b');
    expect(left(place)).toEqual([['partial', 'partial/qemu.rpm'], ['partial', 'partial/qemu.rpm']]);
  });

  it('starts empty the first time, even over what the image itself left there', () => {
    const place = folder();
    downloaded(place);
    prepared(place, 'setup-a');
    expect(left(place)).toEqual([[], []]);
  });

  it('tells the package manager to keep what it downloads', () => {
    const place = folder();
    for (const cache of managerIn(place).caches) mkdirSync(cache);
    prepared(place, 'setup-a');
    expect(existsSync(join(place, 'kept'))).toBe(true);
  });
});
