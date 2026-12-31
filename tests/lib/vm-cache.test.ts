import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';
import { basesNoCheckoutWants, checkoutsIn, removeBases, rootBaseName, VM_CACHE } from './vm-cache.js';

const aPlace = freshPlaces('vm-cache-');

const checkout = (files: Readonly<Record<string, string>>): string => {
  const place = aPlace();
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(place, file)), { recursive: true });
    writeFileSync(join(place, file), content);
  }
  return place;
};

const FROM = ['scripts/packages.sh', 'pins.json'];
const TODAY = ['1796142748'];

describe('the VM images kept on this computer', () => {
  it('are kept once in the account\'s own home for every checkout, not in the throwaway home a test file is given', () => {
    expect(homedir()).not.toBe(userInfo().homedir);
    expect(VM_CACHE).toBe(join(userInfo().homedir, '.cache', 'koala', 'vm'));
  });

  it('name one base image for two checkouts that would build the same, and another for one that would not', () => {
    const same = [checkout({ 'scripts/packages.sh': 'a', 'pins.json': 'p' }), checkout({ 'scripts/packages.sh': 'a', 'pins.json': 'p' })].map((at) => rootBaseName(at, FROM, TODAY));
    expect(same[0]).toMatch(/^root-base-[0-9a-f]{16}\.qcow2$/);
    expect(same[1]).toBe(same[0]);
    expect(rootBaseName(checkout({ 'scripts/packages.sh': 'b', 'pins.json': 'p' }), FROM, TODAY)).not.toBe(same[0]);
    expect(rootBaseName(checkout({ 'scripts/packages.sh': 'a' }), FROM, TODAY)).toBeUndefined();
  });

  it('count every checkout git lists, the main one included', () => {
    expect(checkoutsIn('worktree /code/koala\nHEAD aa\nbranch refs/heads/main\n\nworktree /code/koala two\nHEAD bb\ndetached\n')).toEqual(['/code/koala', '/code/koala two']);
  });

  it('drops a base image only once no checkout would use it, and touches nothing else', () => {
    const ours = checkout({ 'scripts/packages.sh': 'a', 'pins.json': 'p' });
    const theirs = checkout({ 'scripts/packages.sh': 'b', 'pins.json': 'p' });
    const older = checkout({ 'pins.json': 'p' });
    const [mine, wanted] = [ours, theirs].map((at) => rootBaseName(at, FROM, TODAY)!);
    const kept = [mine!, wanted!, 'root-base-0000000000000000.qcow2', 'root-base-0000000000000000.qcow2.lock', 'AlmaLinux-10.qcow2'];
    const folder = checkout(Object.fromEntries(kept.map((file) => [file, ''])));
    const unwanted = basesNoCheckoutWants(readdirSync(folder), [ours, theirs, older], FROM, TODAY);
    expect(unwanted).toEqual(['root-base-0000000000000000.qcow2']);
    removeBases(folder, unwanted);
    expect(readdirSync(folder).sort()).toEqual(kept.filter((file) => file !== 'root-base-0000000000000000.qcow2').sort());
  });

  it('drops what a build that was killed left half-made, unless a checkout would build that same base', () => {
    const ours = checkout({ 'scripts/packages.sh': 'a', 'pins.json': 'p' });
    const mine = `${rootBaseName(ours, FROM, TODAY)}.partial`;
    expect(basesNoCheckoutWants([mine, 'root-base-0000000000000000.qcow2.partial'], [ours], FROM, TODAY)).toEqual(['root-base-0000000000000000.qcow2.partial']);
  });
});
