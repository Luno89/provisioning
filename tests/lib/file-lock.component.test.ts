import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { keptOnce, locked, lockHolder } from './file-lock.js';
import { freshPlaces } from './fresh-places.js';
import { here } from './processes.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const TSX = join(CHECKOUT, 'node_modules', '.bin', 'tsx');
const HOLD = join(CHECKOUT, 'tests', 'tiers', 'fixture-lock', 'hold-file.ts');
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

describe('what one run on this computer holds at a time', () => {
  it('is not taken by a second that asks before the first has written who it is', async () => {
    const lock = join(folder(), 'cache.lock');
    const order: string[] = [];
    let second: Promise<void> | undefined;
    await locked(lock, 'the cache', async () => {
      writeFileSync(lock, '');
      second = locked(lock, 'the cache', async () => { order.push('second'); });
      await new Promise((settle) => setImmediate(settle));
      order.push('first done');
    });
    await second;
    expect(order).toEqual(['first done', 'second']);
  });

  it('is held by one process at a time when many ask at once, over what a gone run left', async () => {
    const place = folder();
    const lock = join(place, 'cache.lock');
    writeFileSync(lock, String(2 ** 22 + 1));
    const runs = await Promise.all(Array.from({ length: 6 }, () => here.run({ command: TSX, args: [HOLD, lock, join(place, 'inside')], cwd: CHECKOUT })));
    expect(runs.map((run) => ({ code: run.code, stderr: run.stderr }))).toEqual(runs.map(() => ({ code: 0, stderr: '' })));
    expect(readdirSync(place)).toEqual([]);
  });

  it('passes to the one waiting the moment the process holding it is killed', async () => {
    const lock = join(folder(), 'cache.lock');
    const input = new PassThrough();
    let took: () => void = () => undefined;
    const taken = new Promise<void>((done) => { took = done; });
    const holder = here.start({ command: TSX, args: [HOLD, lock], cwd: CHECKOUT }, { input, heard: { stdout: (chunk) => { if (chunk.includes('holding')) took(); } } });
    await Promise.race([taken, holder.ended.then((ended) => { throw new Error(`the holder ended (${ended.code}) before it held the lock: ${ended.stderr}`); })]);
    const next = locked(lock, 'the cache', async () => 'held next');
    process.kill(Number(readFileSync(lock, 'utf8')), 'SIGKILL');
    expect(await next).toBe('held next');
    await holder.ended;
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
