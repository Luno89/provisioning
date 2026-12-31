import { describe, expect, it } from 'vitest';
import { judging, limitAsked, signsBetween, STUCK, working, type ProcessRead, type Signs, type TreeRead } from './stuck.js';
import { usualOf, type Timed } from './timings.js';

const busy = (ms: number): Signs => ({ ms, cpuMs: ms * 0.8, wrote: 0, started: 0, ended: 0, processes: 2 });
const flat = (ms: number): Signs => ({ ms, cpuMs: 0, wrote: 0, started: 0, ended: 0, processes: 2 });
const waiting = (ms: number, what: string): Signs => ({ ...flat(ms), waiting: what });

const usual = { seconds: 10, runs: 5 };
const aTest = (more: Partial<Parameters<typeof judging>[0]> = {}) => judging({ what: () => 'a.test.ts > takes a while', usual: () => usual, flatAtLeast: 1, ...more });

describe('the allowance a run is given before it is looked at', () => {
  it('starts at twice what its record says is usual', () => {
    expect(STUCK.beyond).toBe(2);
  });

  it('counts as work a hundredth of the time spent on the processor or waiting for one, anything written, or a process starting or ending', () => {
    expect(STUCK.working).toBe(0.01);
    expect(working({ ms: 1000, cpuMs: 10, wrote: 0, started: 0, ended: 0, processes: 1 })).toBe(true);
    expect(working({ ms: 1000, cpuMs: 9, wrote: 0, started: 0, ended: 0, processes: 1 })).toBe(false);
    expect(working({ ms: 1000, cpuMs: 0, wrote: 1, started: 0, ended: 0, processes: 1 })).toBe(true);
    expect(working({ ms: 1000, cpuMs: 0, wrote: 0, started: 1, ended: 0, processes: 1 })).toBe(true);
    expect(working({ ms: 1000, cpuMs: 0, wrote: 0, started: 0, ended: 1, processes: 1 })).toBe(true);
  });
});

describe('a run within what its record says is usual', () => {
  it('has nothing said of it, working or not', () => {
    const judge = aTest();
    expect(judge.read(busy(9_000))).toEqual({ said: [] });
    expect(judge.read(flat(10_000))).toEqual({ said: [] });
  });
});

describe('a run beyond its record that is still working', () => {
  it('is reported once as it passes its allowance, which doubles, and is never called stuck', () => {
    const judge = aTest();
    expect(judge.read(busy(19_000))).toEqual({ said: [] });
    expect(judge.read(busy(1_000))).toEqual({ said: ['a.test.ts > takes a while: 20 s so far, usually 10 s over its last 5 runs; it is still working (16 s of processor time, 2 processes), so its allowance doubles to 40 s'] });
    expect(judge.read(busy(10_000))).toEqual({ said: [] });
    expect(judge.read(busy(9_000))).toEqual({ said: [] });
    expect(judge.read(busy(1_000))).toEqual({ said: ['a.test.ts > takes a while: 40 s so far, usually 10 s over its last 5 runs; it is still working (16 s of processor time, 2 processes), so its allowance doubles to 80 s'] });
    expect(judge.read(busy(39_000))).toEqual({ said: [] });
    expect(judge.read(busy(1_000)).said).toEqual([expect.stringContaining('so its allowance doubles to 2.7 min')]);
  });

  it('says what it wrote and which processes came and went among the signs of work', () => {
    const judge = aTest();
    expect(judge.read({ ms: 20_000, cpuMs: 0, wrote: 2048, started: 3, ended: 2, processes: 4 }).said).toEqual([
      'a.test.ts > takes a while: 20 s so far, usually 10 s over its last 5 runs; it is still working (2048 bytes written, 3 processes started, 2 ended, 4 processes), so its allowance doubles to 40 s',
    ]);
  });

  it('is never ended while it burns the processor, however long, when no one set a limit', () => {
    const judge = aTest();
    const said: string[] = [];
    for (let second = 0; second < 100_000; second += 5) {
      const judged = judge.read(busy(5_000));
      expect(judged.stuck).toBeUndefined();
      expect(judged.stopped).toBeUndefined();
      said.push(...judged.said);
    }
    expect(said).toHaveLength(13);
  });
});

describe('a run beyond its record that shows no sign of work for a whole allowance', () => {
  it('is called stuck, saying how long it ran against its usual and what was read flat for how long', () => {
    const judge = aTest();
    expect(judge.read(flat(19_000))).toEqual({ said: [] });
    expect(judge.read(flat(1_000))).toEqual({
      said: [],
      stuck: 'stuck: a.test.ts > takes a while has run 20 s, usually 10 s over its last 5 runs, and showed no sign of work for the last 20 s, its allowance being 20 s: its 2 processes used 0 ms of processor time, wrote nothing, and none started or ended',
    });
  });

  it('is not called stuck while flat for less than the allowance, and is once the flat time reaches the doubled allowance', () => {
    const judge = aTest();
    expect(judge.read(busy(15_000))).toEqual({ said: [] });
    expect(judge.read(flat(5_000)).said).toEqual([expect.stringContaining('so its allowance doubles to 40 s')]);
    expect(judge.read(flat(34_000))).toEqual({ said: [] });
    expect(judge.read(flat(1_000)).stuck).toBe('stuck: a.test.ts > takes a while has run 55 s, usually 10 s over its last 5 runs, and showed no sign of work for the last 40 s, its allowance being 40 s: its 2 processes used 0 ms of processor time, wrote nothing, and none started or ended');
  });

  it('counts a trickle under a hundredth of the processor as no work, and says how much it was', () => {
    const judge = aTest();
    const trickle: Signs = { ms: 20_000, cpuMs: 120, wrote: 0, started: 0, ended: 0, processes: 1 };
    expect(judge.read(trickle).stuck).toContain('its 1 process used 120 ms of processor time, wrote nothing, and none started or ended');
  });

  it('is never called stuck sooner than the least its layer must sit flat, however short its record', () => {
    const judge = judging({ what: () => 'quick.test.ts > is quick', usual: () => ({ seconds: 0.004, runs: 5 }), flatAtLeast: 10 });
    expect(judge.read(flat(9_000))).toEqual({ said: [] });
    expect(judge.read(flat(1_000)).stuck).toBe('stuck: quick.test.ts > is quick has run 10 s, usually 4 ms over its last 5 runs, and showed no sign of work for the last 10 s, its allowance being 10 s: its 2 processes used 0 ms of processor time, wrote nothing, and none started or ended');
  });

  it('names what it was doing when it is called stuck, not what it was doing when it began', () => {
    let doing = 'the unit layer\'s global setup';
    const judge = judging({ what: () => doing, usual: () => usual, flatAtLeast: 1 });
    judge.read(flat(10_000));
    doing = 'the unit layer\'s global setup, in its step Mongo';
    expect(judge.read(flat(10_000)).stuck).toContain('stuck: the unit layer\'s global setup, in its step Mongo has run 20 s');
  });
});

describe('a run with no record yet', () => {
  it('is judged on its signs of work alone: never while working, and stuck once flat for the least its layer must sit flat', () => {
    const judge = judging({ what: () => 'new.test.ts > is new', usual: () => undefined, flatAtLeast: 10 });
    for (let at = 0; at < 600; at += 5) expect(judge.read(busy(5_000))).toEqual({ said: [] });
    expect(judge.read(flat(9_000))).toEqual({ said: [] });
    expect(judge.read(flat(1_000))).toEqual({
      said: [],
      stuck: 'stuck: new.test.ts > is new has run 10.2 min, with no earlier run to judge it by, and showed no sign of work for the last 10 s: its 2 processes used 0 ms of processor time, wrote nothing, and none started or ended',
    });
  });

  it('starts its flat time again each time it works', () => {
    const judge = judging({ what: () => 'new.test.ts > is new', usual: () => undefined, flatAtLeast: 10 });
    expect(judge.read(flat(9_000))).toEqual({ said: [] });
    expect(judge.read(busy(1_000))).toEqual({ said: [] });
    expect(judge.read(flat(9_000))).toEqual({ said: [] });
    expect(judge.read(flat(1_000)).stuck).toContain('has run 20 s, with no earlier run to judge it by, and showed no sign of work for the last 10 s:');
  });
});

describe('time spent waiting for a lock or for admission', () => {
  it('is not the run\'s time: it is said once, and neither counts toward the allowance nor as flat time', () => {
    const judge = aTest();
    expect(judge.read(flat(15_000))).toEqual({ said: [] });
    expect(judge.read(waiting(600_000, 'the timed-run lock'))).toEqual({ said: ['a.test.ts > takes a while: waiting for the timed-run lock, which is not counted as its time'] });
    expect(judge.read(waiting(600_000, 'the timed-run lock'))).toEqual({ said: [] });
    expect(judge.read(busy(4_000))).toEqual({ said: [] });
    expect(judge.read(busy(1_000)).said).toEqual([expect.stringContaining('a.test.ts > takes a while: 20 s so far')]);
  });

  it('starts the flat time again, so a run is called stuck only for what it did not do after it was let in', () => {
    const judge = aTest();
    expect(judge.read(flat(19_000))).toEqual({ said: [] });
    expect(judge.read(waiting(5_000, 'memory')).said).toHaveLength(1);
    expect(judge.read(flat(1_000)).stuck).toBeUndefined();
    expect(judge.read(flat(18_000)).stuck).toBeUndefined();
    expect(judge.read(flat(1_000)).stuck).toContain('has run 39 s, usually 10 s over its last 5 runs, and showed no sign of work for the last 20 s, its allowance being 20 s:');
  });
});

describe('a limit the person set', () => {
  it('stops a run at that many seconds of its own time, working or not, naming who set it', () => {
    const judge = aTest({ limit: { seconds: 30, setBy: 'KOALA_TEST_HANG_LIMIT' } });
    expect(judge.read(busy(29_000)).stopped).toBeUndefined();
    expect(judge.read(busy(1_000)).stopped).toBe('a.test.ts > takes a while: stopped at 30 s, the limit KOALA_TEST_HANG_LIMIT sets; it was still working');
  });

  it('says how long it had shown no sign of work when it stops one that was flat', () => {
    const judge = aTest({ limit: { seconds: 2, setBy: 'KOALA_SETUP_HANG_LIMIT' } });
    expect(judge.read(flat(2_000)).stopped).toBe('a.test.ts > takes a while: stopped at 2 s, the limit KOALA_SETUP_HANG_LIMIT sets; it had shown no sign of work for 2 s');
  });

  it('is any number of seconds above zero, and nothing when none was set', () => {
    expect(limitAsked('KOALA_TEST_HANG_LIMIT', undefined)).toBeUndefined();
    expect(limitAsked('KOALA_TEST_HANG_LIMIT', '7200')).toEqual({ seconds: 7200, setBy: 'KOALA_TEST_HANG_LIMIT' });
    expect(() => limitAsked('KOALA_TEST_HANG_LIMIT', 'soon')).toThrow('KOALA_TEST_HANG_LIMIT=soon is no number of seconds above zero');
    expect(() => limitAsked('KOALA_TEST_HANG_LIMIT', '0')).toThrow('KOALA_TEST_HANG_LIMIT=0 is no number of seconds above zero');
  });
});

const read = (pid: number, cpuMs: number, wrote: number | undefined = 0, started = 's'): ProcessRead => ({ pid, started, parent: 1, state: 'S', cpuMs, wrote });
const tree = (at: number, ...processes: ProcessRead[]): TreeRead => ({ at, processes });

describe('the signs of work between two readings of a process tree', () => {
  it('are the processor time its processes used or waited for, what they wrote, and which started or ended', () => {
    expect(signsBetween(tree(1000, read(1, 100, 50), read(2, 10, 0)), tree(6000, read(1, 400, 80), read(3, 25, 7)))).toEqual({ ms: 5000, cpuMs: 325, wrote: 37, started: 1, ended: 1, processes: 2 });
  });

  it('tell a process from another that later took its number', () => {
    expect(signsBetween(tree(0, read(7, 900, 0, 'early')), tree(1000, read(7, 5, 0, 'late')))).toEqual({ ms: 1000, cpuMs: 5, wrote: 0, started: 1, ended: 1, processes: 1 });
  });

  it('are flat when nothing moved, and count nothing for a process whose writing cannot be read', () => {
    expect(signsBetween(tree(0, read(1, 100, undefined)), tree(1000, read(1, 100, undefined)))).toEqual({ ms: 1000, cpuMs: 0, wrote: 0, started: 0, ended: 0, processes: 1 });
  });

  it('carry what the tree is waiting for', () => {
    expect(signsBetween(tree(0), { ...tree(1000), waiting: 'the timed-run lock' }).waiting).toBe('the timed-run lock');
  });
});

const timed = (commit: string, name: string, seconds: number, kind: Timed['kind'] = 'test'): Timed => ({ at: '2026-12-28T00:00:00Z', commit, kind, name, seconds });

describe('what a run usually takes', () => {
  it('is the middle of its last five runs, one a commit, of its own kind and name', () => {
    const history = [...['1', '2', '3', '4', '5', '6', '7'].map((commit, index) => timed(commit, 'a > b', index < 2 ? 300 : 10 + index)), timed('7', 'a > b', 99, 'hook'), timed('7', 'c > d', 1)];
    expect(usualOf(history, 'test', 'a > b')).toEqual({ seconds: 14, runs: 5 });
    expect(usualOf(history, 'hook', 'a > b')).toEqual({ seconds: 99, runs: 1 });
  });

  it('is nothing for what has never been recorded', () => {
    expect(usualOf([timed('1', 'a > b', 3)], 'test', 'new > one')).toBeUndefined();
  });
});
