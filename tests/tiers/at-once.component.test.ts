import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Failures } from '../lib/audits.js';
import { atOnceIn, FAILED_FIRST, SAID_AT_ONCE, STOP_AT_FIRST } from '../lib/at-once.js';
import { freshPlaces } from '../lib/fresh-places.js';
import { PASSED_ON } from '../lib/passed-on.js';
import type { Timed } from '../lib/timings.js';
import { COLLECTION, RUN_ENDED, type RunEnded } from '../coupling/staged.js';
import { failuresIn, vitestIn } from './inner-run.js';

const FIXTURE = join(import.meta.dirname, 'fixture-at-once');
const named = (name: string): string => `tests/tiers/fixture-at-once/${name}.runs.ts`;
const aPlace = freshPlaces('at-once-');

interface Ran { code: number | null; said: string; order: string[]; place: string; file: (name: string) => string }

async function ran(env: Record<string, string> = {}, args: string[] = ['--maxWorkers=1'], before: (file: (name: string) => string) => void = () => undefined): Promise<Ran> {
  const place = aPlace();
  const file = (name: string): string => join(place, name);
  writeFileSync(file('order'), '');
  before(file);
  const run = await vitestIn(FIXTURE, { CI: '1', FORCE_COLOR: '0', KOALA_TEST_RUNS: file('runs'), FIXTURE_ORDER_IN: file('order'), FIXTURE_SEEN_IN: file('seen'), KOALA_GATE_FAILURES: file('failures.json'), KOALA_GATE_TIMINGS: file('timings.jsonl'), KOALA_GATE_COMMIT: 'c1', KOALA_GATE_BRANCH: 'main', [PASSED_ON]: file('passed'), [SAID_AT_ONCE]: file('said.jsonl'), ...env }, ['run', ...args]);
  return { code: run.code, said: `${run.stdout}${run.stderr}`, order: readFileSync(file('order'), 'utf8').split('\n').filter(Boolean), place, file };
}

const passedIn = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).flatMap((name) => readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean).map((line) => (JSON.parse(line) as { file: string }).file)).sort() : []);
const timed = (name: string, seconds: number): string => ['c7', 'c8', 'c9'].map((commit, at) => `${JSON.stringify({ at: `2026-12-2${at}T00:00:00.000Z`, commit, kind: 'file', name: named(name), seconds } satisfies Timed)}\n`).join('');

describe('a long run in which a file fails', () => {
  it('has recorded the failure, with its branch and commit, before the next file starts, and says it with the command that runs it alone', async () => {
    const { code, said, order, file } = await ran();
    expect(code, said).toBe(1);
    expect(order).toEqual(['a-fails', 'b-reads', 'c-cut', 'c-cut again']);
    const whileGoing = JSON.parse(readFileSync(file('seen'), 'utf8')) as Failures;
    expect(whileGoing[named('a-fails')]).toEqual([{ at: expect.any(String), why: expect.stringContaining('fails on what it expected: expected undefined to be \'1\''), branch: 'main', commit: 'c1' }]);
    expect(failuresIn(file('failures.json'))).toEqual(whileGoing);
    const [told] = atOnceIn(readFileSync(file('said.jsonl'), 'utf8'));
    expect(told?.lines[0]).toBe(`✗ failed just now: ${named('a-fails')}`);
    expect(told?.lines.at(-1)).toBe('    run it alone: cd apps/backend && npx vitest run --project unit ../../tests/tiers/fixture-at-once/a-fails.runs.ts');
    expect(said).toContain(told!.lines.join('\n'));
  });

  it('keeps what passed for this very code, and not what failed, nor a file only part of which was asked for', async () => {
    const whole = await ran();
    expect(passedIn(whole.file('passed'))).toEqual([named('b-reads'), named('c-cut')]);
    const part = await ran({}, ['--maxWorkers=1', '-t', 'comes after it']);
    expect(part.code, part.said).toBe(0);
    expect(passedIn(part.file('passed'))).toEqual([]);
  });

  it('ends at once when it stops at the first failure, and what it cut short counts nowhere as a pass', async () => {
    const { code, said, order, file, place } = await ran({ [STOP_AT_FIRST]: '1', FIXTURE_CUT: '1', [COLLECTION]: '' }, ['--maxWorkers=1', 'a-fails', 'b-reads']);
    expect(code, said).toBe(1);
    expect(order).toEqual(['a-fails']);
    expect(said).toContain('the run ends here');
    expect(passedIn(file('passed'))).toEqual([]);
    expect(place).toBeDefined();

    const staged = join(aPlace(), 'staged');
    mkdirSync(staged);
    const cut = await ran({ [STOP_AT_FIRST]: '1', FIXTURE_CUT: '1', [COLLECTION]: staged }, ['--maxWorkers=2', 'a-fails', 'c-cut']);
    expect(cut.code, cut.said).toBe(1);
    expect(cut.order).not.toContain('c-cut again');
    expect(passedIn(cut.file('passed'))).toEqual([]);
    const timings = existsSync(cut.file('timings.jsonl')) ? readFileSync(cut.file('timings.jsonl'), 'utf8') : '';
    expect(timings).not.toContain(`"kind":"file","name":"${named('c-cut')}"`);
    const ended = readdirSync(staged).map((tag) => join(staged, tag, RUN_ENDED)).filter((path) => existsSync(path)).map((path) => JSON.parse(readFileSync(path, 'utf8')) as RunEnded);
    expect(ended.map((one) => one.results[named('c-cut')])).toEqual(['skipped']);
  });

  it('ends at once also when the end is said while another file\'s process is still starting, which then runs none of its tests', async () => {
    const staged = join(aPlace(), 'staged');
    mkdirSync(staged);
    const cut = await ran({ [STOP_AT_FIRST]: '1', FIXTURE_LATE: 'c-cut', [COLLECTION]: staged }, ['--maxWorkers=2', 'a-fails', 'c-cut']);
    expect(cut.code, cut.said).toBe(1);
    expect(cut.order, cut.said).toEqual(['a-fails']);
    expect(passedIn(cut.file('passed'))).toEqual([]);
    const [run] = readdirSync(staged);
    expect((JSON.parse(readFileSync(join(staged, run!, RUN_ENDED), 'utf8')) as RunEnded).results).toEqual({ [named('a-fails')]: 'failed', [named('c-cut')]: 'skipped' });
  });

  it('settles a failure on record once the file passes in a long run, and leaves it standing when it passed only alone', async () => {
    const before = (file: (name: string) => string): void => writeFileSync(file('failures.json'), JSON.stringify({ [named('a-fails')]: [{ at: '2026-12-29T00:00:00.000Z', why: 'broke', branch: 'main', commit: 'c0' }] }));
    const long = await ran({ FIXTURE_PASSES: '1' }, ['--maxWorkers=1', 'a-fails'], before);
    expect(long.code, long.said).toBe(0);
    expect(failuresIn(long.file('failures.json'))[named('a-fails')]).toEqual([{ at: '2026-12-29T00:00:00.000Z', why: 'broke', branch: 'main', commit: 'c0', passed: expect.any(String) }]);
    const alone = await ran({ FIXTURE_PASSES: '1', [FAILED_FIRST]: '1' }, ['--maxWorkers=1', 'a-fails'], before);
    expect(alone.code, alone.said).toBe(0);
    expect(failuresIn(alone.file('failures.json'))[named('a-fails')]?.[0]).not.toHaveProperty('passed');
    expect(passedIn(alone.file('passed'))).toEqual([named('a-fails')]);
  });
});

describe('the order a layer\'s files really start in', () => {
  it('is the shortest usual time first', async () => {
    const { said, order } = await ran({ FIXTURE_PASSES: '1' }, ['--maxWorkers=1'], (file) => writeFileSync(file('timings.jsonl'), `${timed('a-fails', 9)}${timed('b-reads', 5)}${timed('c-cut', 1)}`));
    expect(order, said).toEqual(['c-cut', 'c-cut again', 'b-reads', 'a-fails']);
  });

  it('puts first a file that failed lately and one the change reaches, whatever they take', async () => {
    const timings = (file: (name: string) => string): void => writeFileSync(file('timings.jsonl'), `${timed('a-fails', 9)}${timed('b-reads', 5)}${timed('c-cut', 1)}`);
    const failed = await ran({ FIXTURE_PASSES: '1' }, ['--maxWorkers=1'], (file) => {
      timings(file);
      writeFileSync(file('failures.json'), JSON.stringify({ [named('a-fails')]: [{ at: '2026-12-29T00:00:00.000Z', why: 'broke' }], [named('b-reads')]: [{ at: '2026-12-01T00:00:00.000Z', why: 'long ago' }] }));
    });
    expect(failed.order, failed.said).toEqual(['a-fails', 'c-cut', 'c-cut again', 'b-reads']);
    const reached = await ran({ FIXTURE_PASSES: '1', KOALA_CHANGED_FILES: named('b-reads') }, ['--maxWorkers=1'], timings);
    expect(reached.order, reached.said).toEqual(['b-reads', 'c-cut', 'c-cut again', 'a-fails']);
  });
});
