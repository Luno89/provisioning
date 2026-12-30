import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { locked } from './file-lock.js';

export interface PackageManager {
  caches: readonly string[];
  keeps: string;
}

export interface PackageCache {
  mounts: string[];
  lock: string;
  prepared: string;
  what: string;
}

const DNF_KEEPS = [
  `printf 'keepcache=True\\nmetadata_expire=-1\\n' >> /etc/dnf/dnf.conf`,
  `sed -i 's/^metadata_expire=.*/metadata_expire=-1/' /etc/yum.repos.d/*.repo`,
].join(' && ');

export const DNF5: PackageManager = { caches: ['/var/cache/libdnf5'], keeps: DNF_KEEPS };
export const DNF4: PackageManager = { caches: ['/var/cache/dnf'], keeps: DNF_KEEPS };
export const APT: PackageManager = { caches: ['/var/cache/apt/archives', '/var/lib/apt/lists'], keeps: 'rm -f /etc/apt/apt.conf.d/docker-clean' };

const MARKER = '.koala-made-for';

const short = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 12);

export function packageCache(image: string, manager: PackageManager, madeFor: string, home: string = userInfo().homedir): PackageCache {
  const marker = join(manager.caches[0]!, MARKER);
  const emptied = manager.caches.map((cache) => `mkdir -p '${cache}' && find '${cache}' -mindepth 1 -delete`).join(' && ');
  return {
    mounts: manager.caches.flatMap((cache) => ['-v', `koala-package-cache-${short(`${image}\n${cache}`)}:${cache}`]),
    lock: join(home, '.cache', 'koala', 'package-caches', `${short(image)}.lock`),
    prepared: [
      `if ! { [ -f '${marker}' ] && [ "$(cat '${marker}')" = '${madeFor}' ]; }; then ${emptied} && echo '${madeFor}' > '${marker}'; fi`,
      manager.keeps,
    ].join('\n'),
    what: `the package cache of ${image}`,
  };
}

export function heldPackageCache<T>(cache: PackageCache, work: () => Promise<T>): Promise<T> {
  mkdirSync(dirname(cache.lock), { recursive: true });
  return locked(cache.lock, cache.what, work);
}
