import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { appendFile, mkdir, open, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fakeCommands } from '@koala/provision/testing';
import { scratch } from '../testing/scratch.js';
import { APPLIED, appliedOf, appliedStep, CHECKOUT_FILE, forgetIn, mendApplied, RECORD,recordApplied, recordApplying, runFolderStep } from './applied.js';
import { registerDescription, type StepRecord, type WorldContext } from './registry.js';
import { checkoutFolder, runFolder, type TestRun } from './run.js';

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return { ...real, appendFile: vi.fn(real.appendFile) };
});

const { folder } = scratch('koala-applied-', {});
const ctx: WorldContext = { commands: fakeCommands(() => undefined) };
const quiet = { line: () => undefined };

const happened: string[] = [];
let failApply = false;
registerDescription('applied-unit', (place) => ({
  id: `applied-unit-${place.name ?? ''}`,
  title: `the applied-unit ${place.name ?? ''}`,
  check: async () => ({ done: false, why: 'never applied' }),
  apply: async () => {
    happened.push(`apply ${place.name ?? ''}`);
    if (failApply) throw new Error('it could not be applied');
  },
  remove: async () => { happened.push(`remove ${place.name ?? ''}`); },
}));

const recordOf = (name: string): StepRecord => ({ description: 'applied-unit', module: '@koala/environments/applied-unit', place: { name } });

const unmade = async (root?: string): Promise<TestRun> => ({ root: root ?? await folder(), checkout: '/a/checkout', pid: 4242, started: '987' });

async function runIn(root?: string): Promise<TestRun> {
  const run = await unmade(root);
  await mkdir(runFolder(run), { recursive: true });
  return run;
}

describe('what a test run applied, as its run folder records it', () => {
  it('is nothing in a folder that records nothing', async () => {
    expect(await appliedOf(await folder())).toEqual([]);
  });

  it('holds each step once, at the state it last reached, and drops one forgotten', async () => {
    const run = await runIn();
    await recordApplying(run, recordOf('kept'));
    await recordApplying(run, recordOf('removed'));
    await recordApplied(run, recordOf('kept'));
    await forgetIn(runFolder(run), recordOf('removed'));
    expect(await appliedOf(runFolder(run))).toEqual([{ ...recordOf('kept'), state: 'applied' }]);
  });

  it('tells two places of one description apart, so removing one leaves the other recorded', async () => {
    const run = await runIn();
    await recordApplied(run, recordOf('one'));
    await recordApplied(run, recordOf('two'));
    await forgetIn(runFolder(run), recordOf('one'));
    expect((await appliedOf(runFolder(run))).map((record) => record.place.name)).toEqual(['two']);
  });

  it('is on the disk itself before the step it names goes on, so a power cut never loses the name of a thing that was made', async () => {
    const run = await runIn();
    vi.mocked(appendFile).mockClear();
    await recordApplying(run, recordOf('kept'));
    await recordApplied(run, recordOf('kept'));
    await forgetIn(runFolder(run), recordOf('kept'));
    expect(vi.mocked(appendFile).mock.calls.map(([, , options]) => options)).toEqual([{ flush: true }, { flush: true }, { flush: true }]);
  });

  it('is refused for a run still going whose list ends in a line cut short, naming the file, rather than read as less than it applied', async () => {
    const run = await runIn();
    await recordApplied(run, recordOf('one'));
    const file = join(runFolder(run), APPLIED);
    await writeFile(file, `${readFileSync(file, 'utf8')}{"descr`);
    await expect(appliedOf(runFolder(run))).rejects.toThrow(`line 2 of ${file} is not a whole record, so what that run applied cannot be told: remove what the file names, then ${runFolder(run)}`);
  });
});

describe('mending the list of what a gone run applied, so removing its steps can be recorded in it', () => {
  async function listing(text: string): Promise<{ run: TestRun; list: string }> {
    const run = await runIn();
    const list = join(runFolder(run), APPLIED);
    await writeFile(list, text);
    return { run, list };
  }
  const lineOf = (name: string, state: string): string => `${JSON.stringify({ ...recordOf(name), state })}\n`;

  it('leaves a whole list as the run wrote it', async () => {
    const written = lineOf('kept', 'applying') + lineOf('kept', 'applied') + lineOf('removed', 'applied') + lineOf('removed', 'forgotten');
    const { run, list } = await listing(written);
    await mendApplied(runFolder(run));
    expect(readFileSync(list, 'utf8')).toBe(written);
  });

  it('makes no list for a run that recorded none', async () => {
    const run = await runIn();
    await mendApplied(runFolder(run));
    expect(readdirSync(runFolder(run))).toEqual([]);
  });

  it('replaces a list left empty with a whole one that names nothing', async () => {
    const { run, list } = await listing('');
    const left = await open(list);
    try {
      await mendApplied(runFolder(run));
      expect((await stat(list)).ino).not.toBe((await left.stat()).ino);
    } finally {
      await left.close();
    }
    expect(readFileSync(list, 'utf8')).toBe('');
    expect(readdirSync(runFolder(run))).toEqual([APPLIED]);
  });

  it('drops a last line cut short and keeps what the list still names, so what is removed next is recorded and the list reads whole', async () => {
    const { run, list } = await listing(`${lineOf('one', 'applying')}${lineOf('one', 'applied')}${lineOf('gone', 'applied')}${lineOf('gone', 'forgotten')}${lineOf('two', 'applying')}{"descr`);
    await mendApplied(runFolder(run));
    expect(readFileSync(list, 'utf8')).toBe(lineOf('one', 'applied') + lineOf('two', 'applying'));
    expect(readdirSync(runFolder(run))).toEqual([APPLIED]);
    await forgetIn(runFolder(run), recordOf('two'));
    expect(await appliedOf(runFolder(run))).toEqual([{ ...recordOf('one'), state: 'applied' }]);
  });

  it('is refused for a list broken before its last line, naming the line, and the list is left as it was', async () => {
    const written = `${lineOf('one', 'applied')}{"descr\n${lineOf('two', 'applied')}`;
    const { run, list } = await listing(written);
    await expect(mendApplied(runFolder(run))).rejects.toThrow(`line 2 of ${list} is not a whole record, so what that run applied cannot be told: remove what the file names, then ${runFolder(run)}`);
    expect(readFileSync(list, 'utf8')).toBe(written);
  });
});

describe('a step a test run applies through its record', () => {
  it('is recorded as applying before it is applied and as applied after, so a run killed in between leaves it to be removed', async () => {
    const run = await runIn();
    const step = await appliedStep(run, recordOf('a'));
    expect(step.id).toBe('applied-unit-a');
    failApply = true;
    try {
      await expect(step.apply(ctx, quiet)).rejects.toThrow('it could not be applied');
    } finally {
      failApply = false;
    }
    expect(await appliedOf(runFolder(run))).toEqual([{ ...recordOf('a'), state: 'applying' }]);
    await step.apply(ctx, quiet);
    expect(await appliedOf(runFolder(run))).toEqual([{ ...recordOf('a'), state: 'applied' }]);
  });

  it('is forgotten only once it is removed', async () => {
    const run = await runIn();
    const step = await appliedStep(run, recordOf('b'));
    await step.apply(ctx, quiet);
    happened.length = 0;
    await step.remove!(ctx, quiet);
    expect(happened).toEqual(['remove b']);
    expect(await appliedOf(runFolder(run))).toEqual([]);
  });

  it('applies the step held for it rather than a fresh one, when it is the one its record describes', async () => {
    const run = await runIn();
    const applied: string[] = [];
    const held = { id: 'applied-unit-c', title: 'held', check: async () => ({ done: true as const }), apply: async () => { applied.push('held'); }, remove: async () => undefined };
    await (await appliedStep(run, recordOf('c'), held)).apply(ctx, quiet);
    expect(applied).toEqual(['held']);
  });

  it('refuses a held step that is not the one its record describes', async () => {
    const run = await runIn();
    const held = { id: 'something-else', title: 'held', check: async () => ({ done: true as const }), apply: async () => undefined, remove: async () => undefined };
    await expect(appliedStep(run, recordOf('d'), held)).rejects.toThrow('the step held for applied-unit is something-else, not applied-unit-d, the one its record describes');
  });
});

describe('a test run\'s folder', () => {
  it('is not made until it is applied, and then records the run that made it and the checkout it ran', async () => {
    const run = { ...await unmade(), parent: '1:2:/the/parent' };
    const step = runFolderStep(run);
    expect(await step.check(ctx, quiet)).toEqual({ done: false, why: `${runFolder(run)} is not made yet` });
    await step.apply(ctx, quiet);
    expect(await step.check(ctx, quiet)).toEqual({ done: true });
    expect(JSON.parse(readFileSync(join(runFolder(run), RECORD), 'utf8'))).toEqual({ pid: 4242, started: '987', parent: '1:2:/the/parent' });
    expect(readFileSync(join(checkoutFolder(run.root, run.checkout), CHECKOUT_FILE), 'utf8')).toBe('/a/checkout');
  });

  it('is not taken over from a gone run that had the same process id, and says whose things are in it', async () => {
    const run = await runIn();
    const theirs = JSON.stringify({ pid: 4242, started: '986' });
    await writeFile(join(runFolder(run), RECORD), theirs);
    const left = `${runFolder(run)} holds what gone test run 4242 left`;
    expect(await runFolderStep(run).check(ctx, quiet)).toEqual({ done: false, why: left });
    await expect(runFolderStep(run).apply(ctx, quiet)).rejects.toThrow(`${left}: the sweep of what gone test runs left removes it before this run's folder is made`);
    expect(readFileSync(join(runFolder(run), RECORD), 'utf8')).toBe(theirs);
  });

  it('is not taken over from a gone run that had the same process id and whose record was cut short, and says so', async () => {
    const run = { ...await unmade(), pid: 2_000_000_000 };
    await mkdir(runFolder(run), { recursive: true });
    await writeFile(join(runFolder(run), RECORD), '');
    const left = `${runFolder(run)} holds what gone test run ${run.pid} (its record was cut short, as by a power cut) left`;
    expect(await runFolderStep(run).check(ctx, quiet)).toEqual({ done: false, why: left });
    await expect(runFolderStep(run).apply(ctx, quiet)).rejects.toThrow(`${left}: the sweep of what gone test runs left removes it before this run's folder is made`);
    expect(readFileSync(join(runFolder(run), RECORD), 'utf8')).toBe('');
  });

  it('has its record and its checkout\'s name replaced whole, so whoever opened either before still reads all of it, and nothing is left beside them', async () => {
    const run = await unmade();
    const step = runFolderStep(run);
    await step.apply(ctx, quiet);
    const files = [join(runFolder(run), RECORD), join(checkoutFolder(run.root, run.checkout), CHECKOUT_FILE)];
    const opened = await Promise.all(files.map(async (file) => ({ file, inode: (await stat(file)).ino, handle: await open(file) })));
    try {
      await step.apply(ctx, quiet);
      for (const { file, inode, handle } of opened) {
        expect((await stat(file)).ino).not.toBe(inode);
        expect(await handle.readFile('utf8')).toBe(readFileSync(file, 'utf8'));
      }
    } finally {
      for (const { handle } of opened) await handle.close();
    }
    expect(readdirSync(runFolder(run))).toEqual([RECORD]);
    expect(readdirSync(checkoutFolder(run.root, run.checkout)).sort()).toEqual([String(run.pid), CHECKOUT_FILE]);
  });

  it('records no parent for a run that has none', async () => {
    const run = await unmade();
    await runFolderStep(run).apply(ctx, quiet);
    expect(JSON.parse(readFileSync(join(runFolder(run), RECORD), 'utf8'))).toEqual({ pid: 4242, started: '987' });
  });

  it('is removed, saying so, once nothing it records is left', async () => {
    const run = await unmade();
    const step = runFolderStep(run);
    await step.apply(ctx, quiet);
    const said: string[] = [];
    await step.remove!(ctx, { line: (text) => { said.push(text); } });
    expect(existsSync(runFolder(run))).toBe(false);
    expect(said).toEqual([`removed ${runFolder(run)}`]);
  });

  it('is kept while it still records what the run applied, naming what, so the next run removes it', async () => {
    const run = await unmade();
    const step = runFolderStep(run);
    await step.apply(ctx, quiet);
    await recordApplied(run, recordOf('left'));
    await expect(step.remove!(ctx, quiet)).rejects.toThrow(`${runFolder(run)} still holds what test run 4242 applied: the applied-unit left; it is kept so the next run removes them`);
    expect(existsSync(join(runFolder(run), APPLIED))).toBe(true);
  });

  it('says where the records are kept when they are kept elsewhere', async () => {
    const run = await unmade();
    const elsewhere = await folder();
    await writeFile(join(elsewhere, APPLIED), `${JSON.stringify({ ...recordOf('far'), state: 'applied' })}\n`);
    const step = runFolderStep(run, 'run-folder', elsewhere);
    await step.apply(ctx, quiet);
    await expect(step.remove!(ctx, quiet)).rejects.toThrow(`${runFolder(run)} still holds what test run 4242 applied (recorded in ${elsewhere}): the applied-unit far`);
  });
});
