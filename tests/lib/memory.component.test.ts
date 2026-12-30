import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';
import { memoryNow, programsNow } from './memory.js';

const folder = freshPlaces('proc-');

function processIn(proc: string, pid: string, files: Record<string, string>): void {
  mkdirSync(join(proc, pid));
  for (const [name, said] of Object.entries(files)) writeFileSync(join(proc, pid, name), said);
}

describe('the programs running on this computer', () => {
  it('are read from /proc, passing over one that ended while they were read', () => {
    const proc = folder();
    writeFileSync(join(proc, 'meminfo'), '');
    processIn(proc, '7', { cmdline: '/usr/bin/qemu-system-x86_64\0-name\0lab\0-m\x002048\0', status: 'RssAnon:\t1048576 kB\nRssShmem:\t0 kB\n', cgroup: '0::/system.slice/lab.service\n' });
    processIn(proc, '8', { cmdline: 'node\0' });
    expect(programsNow(proc)).toEqual([{ name: 'the VM lab', holdsMB: 1024, givenMB: 2048 }]);
  });

  it('are read on this computer with no privilege, this very program among them, and leave no more free than there is', () => {
    const programs = programsNow();
    expect(programs.length).toBeGreaterThan(1);
    expect(programs.some((one) => /node|vitest/.test(one.name) && one.holdsMB > 10)).toBe(true);
    const { availableMB, totalMB } = memoryNow();
    expect(availableMB).toBeLessThan(totalMB);
  });
});
