import { spawn, type ChildProcess } from 'node:child_process';
import { openSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';
import { snapshotReport, sweepSnapshots, sweepVmDisks } from './vm-snapshots.js';

const aPlace = freshPlaces('vm-snapshots-');
const [NOW, BEFORE] = ['a'.repeat(12), 'b'.repeat(12)];
const holders: ChildProcess[] = [];
afterEach(async () => {
  for (const one of holders.splice(0)) {
    const gone = new Promise((done) => { one.once('exit', done); });
    one.kill('SIGKILL');
    await gone;
  }
});

function aCache(files: readonly string[]): string {
  const cache = aPlace();
  for (const file of files) writeFileSync(join(cache, file), 'x'.repeat(8192));
  return cache;
}

const FILES = [
  'AlmaLinux-10-GenericCloud.x86_64.qcow2', 'ubuntu-22.04-server-cloudimg-amd64.img',
  `lab-root-${NOW}-${'1'.repeat(12)}.qcow2`, `lab-root-${NOW}-${'1'.repeat(12)}.json`, `lab-root-${NOW}-${'2'.repeat(12)}.qcow2`,
  `lab-root-${BEFORE}-${'1'.repeat(12)}.qcow2`, `lab-root-${BEFORE}-${'1'.repeat(12)}.json`,
  `lab-root-${NOW}-${'3'.repeat(12)}.qcow2.partial`,
  'root-base-0123456789abcdef.qcow2', 'root-base-fedcba9876543210.qcow2',
];

describe('the sweep of the disks the VM suites start from', () => {
  it('removes a root bootstrapped from files the head no longer has, one never finished and an older base, and keeps the head\'s for every suite and what was downloaded', async () => {
    const cache = aCache(FILES);
    utimesSync(join(cache, 'root-base-0123456789abcdef.qcow2'), 1000, 1000);
    const removed = [`lab-root-${BEFORE}-${'1'.repeat(12)}.qcow2`, `lab-root-${NOW}-${'3'.repeat(12)}.qcow2.partial`, 'root-base-0123456789abcdef.qcow2'].sort();

    const asked = await sweepSnapshots(cache, NOW, true);
    expect(asked.removed.map((one) => one.file).sort()).toEqual(removed);
    expect(readdirSync(cache).sort()).toEqual([...FILES].sort());

    const swept = await sweepSnapshots(cache, NOW, false);

    expect(swept.removed.map((one) => one.file).sort()).toEqual(removed);
    expect(swept.removed.every((one) => one.size >= 8192)).toBe(true);
    expect(readdirSync(cache).sort()).toEqual(FILES.filter((file) => !removed.includes(file)).sort());
    expect(Object.fromEntries(swept.kept.map((one) => [one.file, one.why]))).toEqual({
      'AlmaLinux-10-GenericCloud.x86_64.qcow2': 'it was downloaded',
      'ubuntu-22.04-server-cloudimg-amd64.img': 'it was downloaded',
      [`lab-root-${NOW}-${'1'.repeat(12)}.qcow2`]: 'root bootstrapped from the files the head bootstraps from',
      [`lab-root-${NOW}-${'2'.repeat(12)}.qcow2`]: 'root bootstrapped from the files the head bootstraps from',
      'root-base-fedcba9876543210.qcow2': 'the newest base root is bootstrapped on',
    });
  });

  it('keeps one a running program has open, and one being made under its lock', async () => {
    const [open, made] = [`lab-root-${BEFORE}-${'1'.repeat(12)}.qcow2`, `lab-root-${NOW}-${'3'.repeat(12)}.qcow2.partial`];
    const cache = aCache([open, made]);
    writeFileSync(join(cache, `lab-root-${NOW}-${'3'.repeat(12)}.lock`), String(process.pid));
    const holder = spawn('cat', { stdio: ['pipe', 'ignore', 'ignore', openSync(join(cache, open), 'r')] });
    holders.push(holder);
    await new Promise((done) => { holder.once('spawn', done); });

    const swept = await sweepSnapshots(cache, NOW, false);

    expect(swept.removed).toEqual([]);
    expect(Object.fromEntries(swept.kept.map((one) => [one.file, one.why]))).toEqual({ [open]: expect.stringMatching(/^process \d+ \S+ has it open$/), [made]: `process ${process.pid} is making it` });
  });

  it('leaves every base image every checkout shares to the run that builds a newer one, and removes only what a killed build left', async () => {
    const bases = ['root-base-0123456789abcdef.qcow2', 'root-base-fedcba9876543210.qcow2'];
    const cache = aCache([...bases, 'root-base-00000000000000aa.qcow2.partial', 'AlmaLinux-10-GenericCloud.x86_64.qcow2']);

    const swept = await sweepSnapshots(cache, NOW, false, true);

    expect(swept.removed.map((one) => one.file)).toEqual(['root-base-00000000000000aa.qcow2.partial']);
    expect(readdirSync(cache).sort()).toEqual([...bases, 'AlmaLinux-10-GenericCloud.x86_64.qcow2'].sort());
    expect(swept.kept.filter((one) => bases.includes(one.file)).map((one) => one.why)).toEqual(bases.map(() => 'every checkout shares it, and the run that builds a newer one removes it once none would use it'));
  });

  it('sweeps the disks every checkout shares beside this checkout\'s own', async () => {
    const own = aCache([`lab-root-${BEFORE}-${'1'.repeat(12)}.qcow2`, `lab-root-${NOW}-${'1'.repeat(12)}.qcow2`]);
    const shared = aCache(['root-base-00000000000000aa.qcow2.partial', 'root-base-0123456789abcdef.qcow2', 'root-base-fedcba9876543210.qcow2']);

    const swept = await sweepVmDisks(own, shared, NOW, true);

    expect(swept.removed.map((one) => one.file)).toEqual([`lab-root-${BEFORE}-${'1'.repeat(12)}.qcow2`, 'root-base-00000000000000aa.qcow2.partial']);
    expect(swept.kept.map((one) => one.file)).toEqual([`lab-root-${NOW}-${'1'.repeat(12)}.qcow2`, 'root-base-0123456789abcdef.qcow2', 'root-base-fedcba9876543210.qcow2']);
  });

  it('finds nothing where no VM suite ever ran', async () => {
    expect(await sweepSnapshots(join(aPlace(), 'none'), NOW, false)).toEqual({ removed: [], kept: [] });
  });

  it('says what went and what stays with sizes, or that nothing was replaced', () => {
    const GB = 1024 ** 3;
    expect(snapshotReport({ removed: [{ file: 'a.qcow2', size: 12 * GB, why: 'old' }], kept: [{ file: 'b.img', size: GB, why: 'it was downloaded' }] }, false)).toEqual(['removed the VM disk a.qcow2 (12.0 GB): old', 'kept the VM disk b.img (1.0 GB): it was downloaded']);
    expect(snapshotReport({ removed: [], kept: [] }, true)).toEqual(['no VM disk Koala made here was replaced']);
  });
});
