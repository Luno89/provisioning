import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CommandRunner } from '@koala/provision';
import { planSaid, planWorld, statOf, stepOf, type StepRecord, type WorldContext } from '../src/index.js';
import { APPLIED, appliedText, RECORD } from '../src/applied.js';
import { goneRuns } from './leftovers.js';
import { fileRecord } from './world-test-steps.js';

const ctx: WorldContext = { commands: {} as CommandRunner };
const DEAD = 2_000_000_000;

describe('the plan of a world', () => {
  let folder = '';
  beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'plan-test-')); });
  afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

  async function goneRunLeaving(record: StepRecord): Promise<void> {
    const path = join(folder, String(DEAD));
    await mkdir(path, { recursive: true });
    await writeFile(join(path, RECORD), JSON.stringify({ pid: DEAD, started: '1' }));
    await writeFile(join(path, APPLIED), appliedText([{ ...record, state: 'applied' }]));
  }

  it('says create, keep and remove, and shows a recorded step that is gone as drift, applying nothing', async () => {
    const done = fileRecord(folder, 'done');
    const todo = fileRecord(folder, 'todo');
    const left = fileRecord(folder, 'left');
    const drifted = fileRecord(folder, 'drifted');
    await writeFile(done.place.path ?? '', 'x');
    await writeFile(left.place.path ?? '', 'x');
    await goneRunLeaving(left);
    const gone = await goneRuns(folder);

    const actions = await planWorld([await stepOf(done), await stepOf(todo)], ctx, [drifted], gone);

    expect(actions.map((one) => [one.id, one.action])).toEqual([
      ['test-file-left', 'remove'],
      [`run-folder-${DEAD}`, 'remove'],
      ['test-file-drifted', 'remove'],
      ['test-file-done', 'keep'],
      ['test-file-todo', 'create'],
    ]);
    expect(actions[0]?.why).toBe(`left by gone test run ${DEAD}`);
    expect(actions[2]?.why).toBe(`drift: this run recorded it, but ${drifted.place.path} is not made`);
    expect(actions[3]?.why).toBe('already there');
    expect(actions[4]?.why).toBe(`${todo.place.path} is not made`);
    expect(existsSync(todo.place.path ?? '')).toBe(false);
    expect(existsSync(left.place.path ?? '')).toBe(true);
  });

  it('names the run folder and the remedy for a gone run whose record has no registered description, as the sweep does', async () => {
    const path = join(folder, String(DEAD));
    await goneRunLeaving({ description: 'plan-unregistered', module: '@koala/environments/mongo', place: { name: 'x' } });
    const gone = await goneRuns(folder);
    await expect(planWorld([], ctx, [], gone)).rejects.toThrow(`gone test run ${DEAD} left plan-unregistered ({"name":"x"}) in ${join(path, APPLIED)}, and no description plan-unregistered is registered here: run from a checkout that registers plan-unregistered, or remove ${path}`);
  });

  it('shows the folder removal of a gone run that recorded nothing', async () => {
    await mkdir(join(folder, String(DEAD)), { recursive: true });
    await writeFile(join(folder, String(DEAD), RECORD), JSON.stringify({ pid: DEAD, started: '1' }));
    const actions = await planWorld([], ctx, [], await goneRuns(folder));
    expect(actions).toEqual([{ id: `run-folder-${DEAD}`, title: `the folder of gone test run ${DEAD}`, action: 'remove', why: `${join(folder, String(DEAD))} is left behind` }]);
  });

  it('plans nothing for a recorded step that is still there', async () => {
    const held = fileRecord(folder, 'held');
    await writeFile(held.place.path ?? '', 'x');
    expect(await planWorld([], ctx, [held], [])).toEqual([]);
  });

  it('plans a wipe for a done step that wipes, when the scope is asked', async () => {
    const wiping = { id: 'wiping', title: 'a wiping step', check: async () => ({ done: true as const }), apply: async () => undefined, wipe: async () => undefined };
    const plain = { id: 'plain', title: 'a plain step', check: async () => ({ done: true as const }), apply: async () => undefined };
    const actions = await planWorld([wiping, plain], ctx, [], [], { mark: 'abc' });
    expect(actions.map((one) => [one.id, one.action])).toEqual([['wiping', 'wipe'], ['plain', 'keep']]);
    expect(actions[0]?.why).toBe('what it holds under abc is wiped');
    expect((await planWorld([wiping], ctx, [], []))[0]?.action).toBe('keep');
  });

  it('prints one line per action with its sign', () => {
    expect(planSaid([
      { id: 'a', title: 'the A', action: 'create', why: 'not made' },
      { id: 'b', title: 'the B', action: 'keep', why: 'already there' },
      { id: 'c', title: 'the C', action: 'wipe', why: 'wiped' },
      { id: 'd', title: 'the D', action: 'remove', why: 'left by gone test run 1' },
    ])).toBe('+ create the A: not made\n= keep the B: already there\n~ wipe the C: wiped\n- remove the D: left by gone test run 1');
  });

  it('finds the runs whose process is gone, with what they recorded, and not a live run', async () => {
    const left = fileRecord(folder, 'left');
    await goneRunLeaving(left);
    const own = join(folder, String(process.pid));
    await mkdir(own, { recursive: true });
    const gone = await goneRuns(folder);
    expect(gone.map((one) => [one.whose, one.records.map((record) => record.place.name)])).toEqual([[`gone test run ${DEAD}`, ['left']]]);
  });

  describe('beside a run whose files a power cut left cut short', () => {
    const RECORD_CUT = 'its record was cut short, as by a power cut';
    const LIST_CUT = 'its list of what it applied was cut short, as by a power cut, so only what it still names is known';
    const LONG_BEFORE = new Date('2001-01-01T00:00:00Z');

    async function runLeaving(pid: number, files: Record<string, string>): Promise<string> {
      const path = join(folder, String(pid));
      await mkdir(path, { recursive: true });
      for (const [name, text] of Object.entries(files)) await writeFile(join(path, name), text);
      return path;
    }

    it.each([['empty', ''], ['cut in the middle', `{"pid":${DEAD},"sta`], ['all zeroes', '\0\0\0\0']])('finds the run gone when its record is %s and no process has its id, says why, and still finds what it applied', async (_how, text) => {
      const left = fileRecord(folder, 'left');
      const path = await runLeaving(DEAD, { [RECORD]: text, [APPLIED]: appliedText([{ ...left, state: 'applied' }]) });
      const gone = await goneRuns(folder);
      expect(gone).toEqual([{ pid: DEAD, whose: `gone test run ${DEAD} (${RECORD_CUT})`, path, records: [{ ...left, state: 'applied' }] }]);
      expect(planSaid(await planWorld([], ctx, [], gone))).toContain(`- remove the folder of gone test run ${DEAD} (${RECORD_CUT}): ${path} is left behind`);
    });

    it('finds the run gone when its id is now held by a process started after the record was written', async () => {
      const path = await runLeaving(process.pid, { [RECORD]: '' });
      await utimes(join(path, RECORD), LONG_BEFORE, LONG_BEFORE);
      expect((await goneRuns(folder)).map((one) => one.whose)).toEqual([`gone test run ${process.pid} (${RECORD_CUT})`]);
    });

    it('refuses, naming the folder and what to do, when the process of its id was already going as the record was written', async () => {
      const path = await runLeaving(process.pid, { [RECORD]: '' });
      await expect(goneRuns(folder)).rejects.toThrow(`${path} is the folder of test run ${process.pid}, and ${RECORD_CUT}, but process ${process.pid} was already going when it was written, so whether that run is gone cannot be told: once process ${process.pid} has ended, the next sweep removes the folder; if process ${process.pid} is no test run, remove ${path}`);
    });

    it('still leaves a live run whose record is whole, and takes a gone one whose record is whole with nothing said of a cut', async () => {
      const { started } = (await statOf(process.pid))!;
      await runLeaving(process.pid, { [RECORD]: JSON.stringify({ pid: process.pid, started }) });
      await runLeaving(DEAD, { [RECORD]: JSON.stringify({ pid: DEAD, started: '1' }) });
      expect((await goneRuns(folder)).map((one) => one.whose)).toEqual([`gone test run ${DEAD}`]);
    });

    it('keeps every whole line of a list whose last line was cut, and says the list was cut', async () => {
      const left = fileRecord(folder, 'left');
      const whole = appliedText([{ ...left, state: 'applied' }]);
      await runLeaving(DEAD, { [RECORD]: JSON.stringify({ pid: DEAD, started: '1' }), [APPLIED]: `${whole}${whole.slice(0, 20)}` });
      expect((await goneRuns(folder)).map(({ whose, records }) => ({ whose, records }))).toEqual([{ whose: `gone test run ${DEAD} (${LIST_CUT})`, records: [{ ...left, state: 'applied' }] }]);
    });

    it('says both were cut for a folder as the power cut left it: an empty record beside an empty list', async () => {
      await runLeaving(DEAD, { [RECORD]: '', [APPLIED]: '' });
      expect((await goneRuns(folder)).map(({ whose, records }) => ({ whose, records }))).toEqual([{ whose: `gone test run ${DEAD} (${RECORD_CUT}; ${LIST_CUT})`, records: [] }]);
    });

    it('refuses a list broken before its last line, which no cut leaves, naming the file, the line and what to do', async () => {
      const whole = appliedText([{ ...fileRecord(folder, 'left'), state: 'applied' }]);
      const path = await runLeaving(DEAD, { [RECORD]: JSON.stringify({ pid: DEAD, started: '1' }), [APPLIED]: `{"descr\n${whole}` });
      await expect(goneRuns(folder)).rejects.toThrow(`line 1 of ${join(path, APPLIED)} is not a whole record, so what that run applied cannot be told: remove what the file names, then ${path}`);
    });
  });
});
