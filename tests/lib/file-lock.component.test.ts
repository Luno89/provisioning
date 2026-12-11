import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { keptOnce, lockHolder } from './file-lock.js';
import { freshPlaces } from './fresh-places.js';

const folder = freshPlaces('kept-once-');

describe('a cached file several test files need at once', () => {
  it('is built once while they all ask for it, each given the same file', async () => {
    const target = join(folder(), 'base.qcow2');
    let builds = 0;
    const build = async (into: string) => {
      builds += 1;
      await new Promise((settle) => setImmediate(settle));
      writeFileSync(into, 'built');
    };
    const kept = await Promise.all([keptOnce(target, 'the base image', build), keptOnce(target, 'the base image', build), keptOnce(target, 'the base image', build)]);
    expect(builds).toBe(1);
    expect(kept.sort()).toEqual(['built', 'found', 'found']);
    expect(readFileSync(target, 'utf8')).toBe('built');
  });

  it('is built into a cache folder no run has made yet, as on a fresh checkout', async () => {
    const target = join(folder(), 'not-made-yet', 'base.qcow2');
    const built = await keptOnce(target, 'the base image', async (into) => { writeFileSync(into, 'built'); });
    expect(built).toBe('built');
    expect(readFileSync(target, 'utf8')).toBe('built');
  });

  it('is found without building when it is already there', async () => {
    const target = join(folder(), 'base.qcow2');
    writeFileSync(target, 'kept');
    expect(await keptOnce(target, 'the base image', async () => { throw new Error('built again'); })).toBe('found');
  });

  it('is left absent, with neither its partial file nor the lock behind, when its build fails', async () => {
    const made = folder();
    const target = join(made, 'base.qcow2');
    await expect(keptOnce(target, 'the base image', async (into) => { writeFileSync(into, 'half'); throw new Error('the VM did not start'); })).rejects.toThrow('the VM did not start');
    expect(readdirSync(made)).toEqual([]);
  });
});

describe('who holds the lock on making a cached file', () => {
  it('is the process named in it while that process runs, and nobody once it has gone or when nothing holds it', () => {
    const running = (pid: number) => pid === 4242;
    expect(lockHolder('4242', running)).toBe(4242);
    expect(lockHolder('5151', running)).toBeUndefined();
    expect(lockHolder(undefined, running)).toBeUndefined();
    expect(lockHolder('not a pid', running)).toBeUndefined();
  });
});
