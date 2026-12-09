import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CommandRunner } from '@koala/provision';
import { planSaid, planWorld, stepOf, type StepRecord, type WorldContext } from '../src/index.js';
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
});
