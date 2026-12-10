import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { here } from '../lib/processes.js';
import { runOf } from '@koala/environments';
import { goneRunsOf } from '@koala/environments/testing';
import { REFS_LOCK_HELD, TIMED_LOCK_HELD, TIMED_LOCKS, refsLockFolder, timedLockFolder } from './timed-lock.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const TSX = join(CHECKOUT, 'node_modules', '.bin', 'tsx');
const HOLD = join(import.meta.dirname, 'fixture-lock', 'hold.ts');
const aPlace = freshPlaces('timed-lock-');

interface Holding { heard: (text: string) => Promise<void>; holding: () => Promise<number>; said: () => string; release: () => void; ended: Promise<{ code: number }> }

function hold(folder: string, command: string, env: Record<string, string | undefined> = {}, name?: string): Holding {
  const input = new PassThrough();
  let said = '';
  const listening = new Set<() => void>();
  const hear = (chunk: string) => { said += chunk; for (const listener of listening) listener(); };
  const run = here.start({ command: TSX, args: [HOLD, folder, command, ...(name ? [name] : [])], cwd: CHECKOUT, env: { [TIMED_LOCK_HELD]: undefined, [REFS_LOCK_HELD]: undefined, ...env } }, { input, heard: { stdout: hear, stderr: hear } });
  let over: number | undefined;
  const ended = run.ended.then((result) => { over = result.code; for (const listener of listening) listener(); return result; });
  const heard = (text: string): Promise<void> => new Promise((done, failed) => {
    const check = () => {
      if (said.includes(text)) { listening.delete(check); done(); } else if (over !== undefined) { listening.delete(check); failed(new Error(`${command} ended (${over}) before it said ${text}: ${said}`)); }
    };
    listening.add(check);
    check();
  });
  const holding = async (): Promise<number> => {
    await heard('holding as ');
    await heard('.\n');
    return Number(/holding as (\d+)\./.exec(said)![1]);
  };
  return { heard, holding, said: () => said, release: () => input.end(), ended };
}

describe('the lock a timed run holds', () => {
  it('keeps a second run waiting while the first holds it, naming the first, and gives it to the second the moment the first ends', async () => {
    const folder = aPlace();
    const first = hold(folder, 'first layer');
    const firstPid = await first.holding();
    const second = hold(folder, 'second layer');
    await second.heard(`waiting for the timed-run lock, held by pid ${firstPid} running first layer in /a/worktree since `);
    expect(second.said()).not.toContain('holding as');
    first.release();
    await second.holding();
    expect(second.said().match(/waiting for the timed-run lock/g)).toHaveLength(1);
    second.release();
    expect((await second.ended).code).toBe(0);
  });

  it('gives it to the waiting run when the holder is killed', async () => {
    const folder = aPlace();
    const first = hold(folder, 'first layer');
    const firstPid = await first.holding();
    const second = hold(folder, 'second layer');
    await second.heard(`held by pid ${firstPid} `);
    process.kill(firstPid, 'SIGKILL');
    await second.holding();
    second.release();
    expect((await second.ended).code).toBe(0);
  });

  it('never names a run that no longer holds it', async () => {
    const folder = aPlace();
    writeFileSync(join(folder, 'timed-run.holder.json'), JSON.stringify({ worktree: '/old/worktree', command: 'old layer', pid: 2 ** 22 + 1, started: '1', since: '2026-12-01T00:00:00.000Z' }));
    const raw = new PassThrough();
    const holder = here.start({ command: 'sh', args: ['-c', 'exec 9>>"$1"; flock 9; echo held; exec cat >/dev/null', 'sh', join(folder, 'timed-run.lock')] }, { input: raw, heard: { stdout: () => undefined } });
    const second = hold(folder, 'second layer');
    await second.heard('waiting for the timed-run lock, held by a run that has not yet written who it is');
    expect(second.said()).not.toContain('old layer');
    raw.end();
    await holder.ended;
    await second.holding();
    second.release();
    expect((await second.ended).code).toBe(0);
  });

  it('is not taken again by a run inside the run that holds it, and is refused to one that names a run not holding it', async () => {
    const folder = aPlace();
    const outer = hold(folder, 'gather');
    const outerPid = await outer.holding();
    const inner = hold(folder, 'inner layer', { [TIMED_LOCK_HELD]: String(outerPid) });
    const innerPid = await inner.holding();
    expect(inner.said()).not.toContain('waiting');
    inner.release();
    expect((await inner.ended).code).toBe(0);
    const stranger = hold(folder, 'stranger', { [TIMED_LOCK_HELD]: String(innerPid) });
    expect((await stranger.ended).code).not.toBe(0);
    expect(stranger.said()).toContain(`${TIMED_LOCK_HELD} says pid ${innerPid} holds the timed-run lock in ${folder}, but it does not hold it`);
    outer.release();
    expect((await outer.ended).code).toBe(0);
  });

  it('refuses, naming why, when flock is not installed, never holding it without the lock', async () => {
    const bin = join(aPlace(), 'bin');
    mkdirSync(bin);
    for (const program of ['sh', 'cat']) symlinkSync(`/usr/bin/${program}`, join(bin, program));
    symlinkSync(process.execPath, join(bin, 'node'));
    const run = hold(aPlace(), 'a layer', { PATH: bin });
    const ended = await run.ended;
    expect(ended.code).not.toBe(0);
    expect(run.said()).not.toContain('holding as');
    expect(run.said()).toContain('the timed-run lock could not be taken: flock is not installed (util-linux gives it)');
  });

  it('refuses, naming why, when flock fails, never holding it without the lock', async () => {
    const bin = join(aPlace(), 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'flock'), '#!/bin/sh\necho "flock: 9: Bad file descriptor" >&2\nexit 66\n');
    chmodSync(join(bin, 'flock'), 0o755);
    const run = hold(aPlace(), 'a layer', { PATH: `${bin}:${process.env.PATH ?? ''}` });
    const ended = await run.ended;
    expect(ended.code).not.toBe(0);
    expect(run.said()).not.toContain('holding as');
    expect(run.said()).toContain('the timed-run lock could not be taken: flock ended (66): flock: 9: Bad file descriptor');
  });

  it('lives beside the test runs\' folders without being taken for one, so a world can still be planned while it is held', async () => {
    const root = aPlace();
    const holder = hold(timedLockFolder({ [TIMED_LOCKS]: root }), 'a layer');
    await holder.holding();
    try {
      expect(await goneRunsOf(await runOf(process.pid, root, CHECKOUT), [root])).toEqual([]);
    } finally {
      holder.release();
    }
    expect((await holder.ended).code).toBe(0);
  });
});

describe('the lock a refs run holds', () => {
  it('keeps a second refs run waiting while the first holds it, naming the lock and the first, and gives it to the second when the first exits', async () => {
    const folder = refsLockFolder({ [TIMED_LOCKS]: aPlace() });
    const first = hold(folder, 'refs a.ts A', {}, 'refs');
    const firstPid = await first.holding();
    const second = hold(folder, 'refs b.ts B', {}, 'refs');
    await second.heard(`waiting for the refs lock, held by pid ${firstPid} running refs a.ts A in /a/worktree since `);
    expect(second.said()).not.toContain('holding as');
    first.release();
    await second.holding();
    second.release();
    expect((await second.ended).code).toBe(0);
  });

  it('does not wait on a held timed-run lock, and a timed run does not wait on a held refs lock', async () => {
    const root = aPlace();
    const timed = hold(timedLockFolder({ [TIMED_LOCKS]: root }), 'a layer');
    await timed.holding();
    const refs = hold(refsLockFolder({ [TIMED_LOCKS]: root }), 'refs a.ts A', {}, 'refs');
    await refs.holding();
    expect(refs.said()).not.toContain('waiting');
    refs.release();
    expect((await refs.ended).code).toBe(0);
    const refsAgain = hold(refsLockFolder({ [TIMED_LOCKS]: root }), 'refs a.ts A', {}, 'refs');
    await refsAgain.holding();
    timed.release();
    expect((await timed.ended).code).toBe(0);
    const timedAgain = hold(timedLockFolder({ [TIMED_LOCKS]: root }), 'a layer');
    await timedAgain.holding();
    expect(timedAgain.said()).not.toContain('waiting');
    timedAgain.release();
    refsAgain.release();
  });

  it('names its own variable when refused a lock it says it holds', async () => {
    const folder = refsLockFolder({ [TIMED_LOCKS]: aPlace() });
    const stranger = hold(folder, 'stranger', { [REFS_LOCK_HELD]: '4242' }, 'refs');
    expect((await stranger.ended).code).not.toBe(0);
    expect(stranger.said()).toContain(`${REFS_LOCK_HELD} says pid 4242 holds the refs lock in ${folder}, but it does not hold it`);
  });
});
