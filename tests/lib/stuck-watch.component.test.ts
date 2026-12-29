import { afterEach, describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';
import { here } from './processes.js';
import { readTree, treeSaid } from './process-tree.js';
import { processKey } from './stuck.js';
import { watchStuck, type Ended, type StuckWatch } from './stuck-watch.js';
import { dropWaiting, keepWaiting } from './test-runs.js';

const aPlace = freshPlaces('stuck-watch-');
const started: { stop: (signal?: NodeJS.Signals) => void }[] = [];
const watches: StuckWatch[] = [];

afterEach(() => {
  for (const watch of watches.splice(0)) watch.stop();
  for (const child of started.splice(0)) child.stop('SIGKILL');
});

const BURNS = 'const until = Date.now() + 1500; while (Date.now() < until) Math.sqrt(Math.random());';
const SPAWNS = 'for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30; do /bin/true; sleep 0.05; done';
const SLEEPS = 'setInterval(() => undefined, 2 ** 30);';

const child = (command: string, args: string[]) => {
  const one = here.start({ command, args });
  started.push(one);
  return one;
};

interface Watching { said: string[]; ended: Promise<Ended>; verdicts: Ended[]; heard: (text: string) => Promise<void> }

function watching(pid: number, more: { usual?: number; limit?: number; runs?: string } = {}): Watching {
  const said: string[] = [];
  const verdicts: Ended[] = [];
  const listeners: (() => void)[] = [];
  let end!: (ended: Ended) => void;
  const ended = new Promise<Ended>((done) => { end = done; });
  watches.push(watchStuck({
    watched: {
      what: () => 'a child',
      usual: () => (more.usual === undefined ? undefined : { seconds: more.usual, runs: 5 }),
      flatAtLeast: 0.3,
      ...(more.limit === undefined ? {} : { limit: { seconds: more.limit, setBy: 'the test' } }),
    },
    roots: () => [pid],
    lookEveryMs: 50,
    ...(more.runs === undefined ? {} : { runs: more.runs }),
    say: (line) => { said.push(line); for (const listener of listeners.splice(0)) listener(); },
    ended: (verdict) => { verdicts.push(verdict); end(verdict); },
  }));
  const heard = (text: string): Promise<void> => new Promise((done) => {
    const look = (): void => { if (said.some((line) => line.includes(text))) done(); else listeners.push(look); };
    look();
  });
  return { said, ended, verdicts, heard };
}

describe('a real process that is slow but working', () => {
  it('is never called stuck while it burns the processor far past its record, and each doubling of its allowance is said once', async () => {
    const burning = child(process.execPath, ['-e', BURNS]);
    const watch = watching(burning.pid!, { usual: 0.1 });
    expect((await burning.exited).code).toBe(0);
    expect(watch.verdicts).toEqual([]);
    expect(watch.said.length).toBeGreaterThanOrEqual(2);
    expect(watch.said[0]).toMatch(/^a child: .* so far, usually 100 ms over its last 5 runs; it is still working \(.* of processor time, .*\), so its allowance doubles to 600 ms$/);
    expect(new Set(watch.said).size).toBe(watch.said.length);
  });

  it('is never called stuck while all it does is start one short process after another', async () => {
    const spawning = child('sh', ['-c', SPAWNS]);
    const watch = watching(spawning.pid!, { usual: 0.1 });
    expect((await spawning.exited).code).toBe(0);
    expect(watch.verdicts).toEqual([]);
    expect(watch.said.some((line) => /processes? started/.test(line))).toBe(true);
  });
});

describe('a real process that sleeps for ever without touching the processor', () => {
  it('is called stuck once it is past its record and flat for a whole allowance, with its process tree kept', async () => {
    const sleeping = child(process.execPath, ['-e', SLEEPS]);
    const watch = watching(sleeping.pid!, { usual: 0.1 });
    const ended = await watch.ended;
    expect(ended.how).toBe('stuck');
    expect(ended.line).toMatch(/^stuck: a child has run .*, usually 100 ms over its last 5 runs, and showed no sign of work for the last .*, its allowance being .*: its 1 process used \d+ ms of processor time, wrote nothing, and none started or ended$/);
    expect(ended.evidence.join('\n')).toMatch(new RegExp(`^  ${sleeping.pid} asleep \\(S\\), .* of processor time so far: .*node -e setInterval`, 'm'));
  });

  it('is called stuck on its signs of work alone when it has no record', async () => {
    const sleeping = child(process.execPath, ['-e', SLEEPS]);
    const ended = await watching(sleeping.pid!).ended;
    expect(ended.line).toMatch(/^stuck: a child has run .*, with no earlier run to judge it by, and showed no sign of work for the last [^,]*: its 1 process used /);
  });

  it('is not called stuck while it waits for a lock, and is once it has been let in and still does nothing', async () => {
    const runs = aPlace();
    const sleeping = child(process.execPath, ['-e', SLEEPS]);
    keepWaiting(runs, sleeping.pid!, 'the timed-run lock');
    const watch = watching(sleeping.pid!, { usual: 0.1, runs });
    await watch.heard('a child: waiting for the timed-run lock, which is not counted as its time');
    expect(watch.verdicts).toEqual([]);
    dropWaiting(runs, sleeping.pid!);
    expect((await watch.ended).how).toBe('stuck');
  });
});

describe('a real process under a limit the person set', () => {
  it('is stopped at the limit though it is still working', async () => {
    const burning = child(process.execPath, ['-e', BURNS]);
    const ended = await watching(burning.pid!, { usual: 10, limit: 0.4 }).ended;
    expect(ended.how).toBe('limit');
    expect(ended.line).toMatch(/^a child: stopped at [^,]*, the limit the test sets; it was still working$/);
  });

  it('is stopped when the limit is reached, not at the next look after it', async () => {
    const sleeping = child(process.execPath, ['-e', SLEEPS]);
    const ended = await new Promise<Ended>((done) => {
      watches.push(watchStuck({
        watched: { what: () => 'a child', usual: () => undefined, flatAtLeast: 600, limit: { seconds: 0.3, setBy: 'the test' } },
        roots: () => [sleeping.pid!],
        lookEveryMs: 600_000,
        say: () => undefined,
        ended: done,
      }));
    });
    expect(ended.line).toMatch(/^a child: stopped at \d{3} ms, the limit the test sets; /);
  });
});

describe('a watch whose run moves from one thing to the next', () => {
  it('judges each thing from its own start, and names the one it was in when it sat flat', async () => {
    const sleeping = child(process.execPath, ['-e', SLEEPS]);
    const things = ['the first test', 'the second test'];
    let looks = 0;
    const ended = await new Promise<Ended>((done) => {
      watches.push(watchStuck({
        watched: () => {
          looks += 1;
          const at = looks < 4 ? 0 : 1;
          return { key: String(at), watched: { what: () => `a child, in ${things[at]}`, usual: () => undefined, flatAtLeast: 0.3 } };
        },
        roots: () => [sleeping.pid!],
        lookEveryMs: 50,
        say: () => undefined,
        ended: done,
      }));
    });
    expect(ended.line).toMatch(/^stuck: a child, in the second test has run /);
    expect(looks).toBeGreaterThanOrEqual(4 + 6);
  });
});

describe('the reading of a process tree', () => {
  it('finds a process and every process under it, with the processor time each has used', async () => {
    const parent = child('sh', ['-c', 'sleep 1000 & sleep 1000 & wait']);
    const both = await new Promise<ReturnType<typeof readTree>>((done) => {
      const look = (): void => {
        const tree = readTree([parent.pid!]);
        if (tree.processes.length === 3) done(tree); else setImmediate(look);
      };
      look();
    });
    expect(both.processes.map((one) => one.parent)).toEqual([expect.any(Number), parent.pid, parent.pid]);
    expect(both.processes.every((one) => one.cpuMs >= 0 && one.started !== '')).toBe(true);
    expect(treeSaid(both)).toHaveLength(3);
    expect(readTree({ trees: [], alone: [parent.pid!] }).processes.map((one) => one.pid)).toEqual([parent.pid]);
  });

  it('counts nothing written by a process that redraws its own screen, since that says nothing of the work it watches', () => {
    expect(readTree([process.pid]).processes[0]?.wrote).toBeGreaterThan(0);
    expect(readTree({ trees: [process.pid], redraws: [process.pid] }).processes[0]?.wrote).toBe(0);
  });

  it('leaves out a process it is told was there before, and all under it, so a service started earlier is never read as the work of what came after', async () => {
    const parent = child('sh', ['-c', 'sh -c "sleep 1000 & wait" & sleep 1000 & wait']);
    const all = await new Promise<ReturnType<typeof readTree>>((done) => {
      const look = (): void => {
        const tree = readTree([parent.pid!]);
        if (tree.processes.length === 4) done(tree); else setImmediate(look);
      };
      look();
    });
    const service = all.processes.find((one) => one.parent === parent.pid && all.processes.some((under) => under.parent === one.pid))!;
    const read = readTree({ trees: [parent.pid!], without: new Set([processKey(service)]) });
    expect(read.processes.map((one) => one.pid).sort()).toEqual(all.processes.filter((one) => one.pid !== service.pid && one.parent !== service.pid).map((one) => one.pid).sort());
    expect(read.processes).toHaveLength(2);
  });

  it('reads nothing for a process that is gone', () => {
    expect(readTree([2 ** 22 + 1]).processes).toEqual([]);
  });
});
