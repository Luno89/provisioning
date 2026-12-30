import { describe, expect, it } from 'vitest';
import { APT, DNF4, DNF5, packageCache } from './package-cache.js';

const FEDORA = 'fedora:44@sha256:15da97ed9aa94dd3d92c3925eb89520f6c80e07ea7ee24cba848d1f8b6912b3e';
const UBUNTU = 'ubuntu:24.04@sha256:b70dd3c4c01054b2d52f59986b17a9b070612a0a8eee1bc8a8dde885bd120e18';
const DEBIAN = 'debian:13@sha256:3cda3ca472ce45507a5109c6a3907093e24d9ae67d55954c9a07a45665dafba2';

const volumes = (mounts: string[]): string[] => mounts.filter((_, at) => mounts[at - 1] === '-v');

describe('the package cache a fresh computer in a test keeps between runs', () => {
  it('mounts one volume over each folder its package manager keeps downloads in, the same volume every run', () => {
    const cache = packageCache(UBUNTU, APT, 'setup-a', '/home/someone');
    expect(volumes(cache.mounts).map((mount) => mount.split(':')[1])).toEqual(['/var/cache/apt/archives', '/var/lib/apt/lists']);
    expect(packageCache(UBUNTU, APT, 'setup-b', '/home/someone').mounts).toEqual(cache.mounts);
    expect(new Set(volumes(cache.mounts).map((mount) => mount.split(':')[0])).size).toBe(2);
  });

  it('is its own for each pinned image, so no two images share packages', () => {
    const ubuntu = volumes(packageCache(UBUNTU, APT, 'setup-a', '/home/someone').mounts);
    const debian = volumes(packageCache(DEBIAN, APT, 'setup-a', '/home/someone').mounts);
    expect(ubuntu.filter((mount) => debian.includes(mount))).toEqual([]);
    expect(packageCache(UBUNTU, APT, 'setup-a', '/home/someone').lock).not.toBe(packageCache(DEBIAN, APT, 'setup-a', '/home/someone').lock);
  });

  it('is held by one run at a time on this computer, whichever checkout it runs from', () => {
    const lock = packageCache(FEDORA, DNF5, 'setup-a', '/home/someone').lock;
    expect(lock.startsWith('/home/someone/.cache/koala/package-caches/')).toBe(true);
    expect(packageCache(FEDORA, DNF5, 'setup-b', '/home/someone').lock).toBe(lock);
  });

  it('is held in one place for every test file, though each is given a home of its own', () => {
    const own = process.env.HOME;
    const lockFrom = (home: string): string => {
      process.env.HOME = home;
      return packageCache(FEDORA, DNF5, 'setup-a').lock;
    };
    try {
      expect(lockFrom('/tmp/koala-test-home-a')).toBe(lockFrom('/tmp/koala-test-home-b'));
    } finally {
      process.env.HOME = own;
    }
  });

  it('keeps dnf5 and dnf4 downloads where each of them keeps its own', () => {
    expect(volumes(packageCache(FEDORA, DNF5, 'setup-a', '/home/someone').mounts).map((mount) => mount.split(':')[1])).toEqual(['/var/cache/libdnf5']);
    expect(volumes(packageCache(FEDORA, DNF4, 'setup-a', '/home/someone').mounts).map((mount) => mount.split(':')[1])).toEqual(['/var/cache/dnf']);
  });
});
