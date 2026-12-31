import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localCommands, runSteps } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { APPLIED, appliedText, CHECKOUT_FILE, RECORD, runFolderStep } from '../src/applied.js';
import { checkoutFolder, runFolder, runOf } from '../src/run.js';
import { leftoversStep } from './leftovers.js';
import { scratch } from './scratch.js';
import { ended, makerGone, stillRunning, testRuns, type RunningRun } from './test-runs.js';
import { fileRecord } from './world-test-steps.js';

const ctx = { commands: localCommands(process.env) };
const { folder } = scratch('koala-leftovers-', ctx);
const { runningIn } = testRuns(ctx);

const sweep = async (root: string, checkout: string): Promise<string[]> => {
  const reporter = memoryReporter();
  await runSteps([leftoversStep(await runOf(process.pid, root, checkout))], ctx, reporter);
  return reporter.linesOf('leftovers');
};

const goneCheckoutLines = (left: RunningRun, checkout: string): string[] => [
  `removed the folder of test run ${left.run.pid} of ${checkout}, a checkout that is gone: ${runFolder(left.run)}`,
  `stopped process ${left.worker.pid} (sleep infinity), left by test run ${left.run.pid} of ${checkout}, a checkout that is gone`,
];

describe('the sweep of what gone test runs left on this machine', () => {
  it('looks only at folders named as a checkout\'s key, so what else shares its root, even what this user may not read, is left alone', async () => {
    const root = await folder();
    const ours = await folder();
    const someoneElses = join(root, 'systemd-private-0123-ModemManager.service-abc');
    await mkdir(someoneElses);
    await chmod(someoneElses, 0o000);
    try {
      const gone = await makerGone(await runningIn(root, ours));
      const said = await sweep(root, ours);
      await ended(gone.worker);
      expect(said).toContain(`removed the folder of gone test run ${gone.run.pid}: ${runFolder(gone.run)}`);
      expect(existsSync(someoneElses)).toBe(true);
    } finally {
      await chmod(someoneElses, 0o700);
    }
  });

  it('takes every checkout\'s gone runs, their folders and their processes, each said with whose it was, and leaves every live run whatever its checkout', async () => {
    const root = await folder();
    const [ours, other] = [await folder(), await folder()];
    const goneOurs = await makerGone(await runningIn(root, ours));
    const liveOurs = await runningIn(root, ours);
    const goneOther = await makerGone(await runningIn(root, other));
    const liveOther = await runningIn(root, other);
    const said = await sweep(root, ours);
    await ended(goneOurs.worker);
    await ended(goneOther.worker);
    expect(existsSync(runFolder(goneOurs.run))).toBe(false);
    expect(existsSync(runFolder(goneOther.run))).toBe(false);
    expect([goneOurs.worker.signalCode, goneOther.worker.signalCode]).toEqual(['SIGKILL', 'SIGKILL']);
    for (const live of [liveOurs, liveOther]) {
      expect(existsSync(join(runFolder(live.run), 'mongo-data'))).toBe(true);
      expect(stillRunning(live.worker)).toBe(true);
    }
    expect(said).toEqual(expect.arrayContaining([
      `removed the folder of gone test run ${goneOurs.run.pid}: ${runFolder(goneOurs.run)}`,
      `stopped process ${goneOurs.worker.pid} (sleep infinity), left by gone test run ${goneOurs.run.pid}`,
      `removed the folder of gone test run ${goneOther.run.pid} of ${other}: ${runFolder(goneOther.run)}`,
      `stopped process ${goneOther.worker.pid} (sleep infinity), left by gone test run ${goneOther.run.pid} of ${other}`,
    ]));
  });

  it('takes everything made for a checkout that is gone, its folder last, and leaves a gone checkout\'s run that is still going', async () => {
    const root = await folder();
    const ours = await folder();
    const [deleted, deletedStillRunning] = [await folder(), await folder()];
    const left = await makerGone(await runningIn(root, deleted));
    const going = await runningIn(root, deletedStillRunning);
    for (const checkout of [deleted, deletedStillRunning]) await rm(checkout, { recursive: true });
    const said = await sweep(root, ours);
    await ended(left.worker);
    expect(existsSync(checkoutFolder(root, deleted))).toBe(false);
    expect(left.worker.signalCode).toBe('SIGKILL');
    expect(existsSync(join(runFolder(going.run), 'mongo-data'))).toBe(true);
    expect(stillRunning(going.worker)).toBe(true);
    expect(said.slice(-1)).toEqual([`removed the folder of checkout ${deleted}, which is gone: ${checkoutFolder(root, deleted)}`]);
    expect(said).toEqual(expect.arrayContaining(goneCheckoutLines(left, deleted)));
  });

  it('takes what a gone run left under the pid this run now holds, recorded or not, and leaves a folder this process made with no record yet', async () => {
    const root = await folder();
    const ours = await folder();
    const us = await runOf(process.pid, root, ours);
    const recorded = runFolder(us);
    const longBefore = new Date('2001-01-01T00:00:00Z');
    const left = [
      () => writeFile(join(recorded, RECORD), JSON.stringify({ pid: process.pid, started: '1' })),
      () => utimes(recorded, longBefore, longBefore),
    ];
    for (const leave of left) {
      await mkdir(recorded, { recursive: true });
      await writeFile(join(recorded, 'left-behind'), 'by the gone run');
      await leave();
      expect(await sweep(root, ours)).toContain(`removed the folder of gone test run ${process.pid}: ${recorded}`);
      expect(existsSync(recorded)).toBe(false);
    }

    await mkdir(recorded, { recursive: true });
    await writeFile(join(recorded, 'being-made'), 'by this run');
    await sweep(root, ours);
    expect(existsSync(join(recorded, 'being-made'))).toBe(true);
  });

  it('never hands a run the folder a gone run left under the same pid: its folder is not made while it holds that run\'s record, and making it refuses naming the gone run', async () => {
    const root = await folder();
    const ours = await folder();
    const us = await runOf(process.pid, root, ours);
    await mkdir(runFolder(us), { recursive: true });
    await writeFile(join(runFolder(us), RECORD), JSON.stringify({ pid: process.pid, started: '1' }));
    const step = runFolderStep(us);
    expect(await step.check(ctx)).toEqual({ done: false, why: `${runFolder(us)} holds what gone test run ${process.pid} left` });
    await expect(runSteps([step], ctx, memoryReporter())).rejects.toThrow(`${runFolder(us)} holds what gone test run ${process.pid} left: the sweep of what gone test runs left removes it before this run's folder is made`);
    await sweep(root, ours);
    await runSteps([step], ctx, memoryReporter());
    expect(JSON.parse(await readFile(join(runFolder(us), RECORD), 'utf8'))).toEqual({ pid: us.pid, started: us.started });
  });

  it('takes the folder a power cut left with an empty record, saying why, whichever checkout runs next, and that checkout\'s own next run is then made', async () => {
    const root = await folder();
    const [ours, other] = [await folder(), await folder()];
    const left = await makerGone(await runningIn(root, other));
    await writeFile(join(runFolder(left.run), RECORD), '');
    await writeFile(join(runFolder(left.run), APPLIED), '');
    const why = 'its record was cut short, as by a power cut; its list of what it applied was cut short, as by a power cut, so only what it still names is known';
    expect(await sweep(root, ours)).toContain(`removed the folder of gone test run ${left.run.pid} of ${other} (${why}): ${runFolder(left.run)}`);
    expect(existsSync(runFolder(left.run))).toBe(false);
    await runSteps([runFolderStep(await runOf(process.pid, root, other))], ctx, memoryReporter());
  });

  it('removes what a list with a cut last line still names, and a sweep that fails partway leaves a list the next one reads', async () => {
    const root = await folder();
    const ours = await folder();
    const files = await folder();
    const refuse = join(files, 'refuse');
    await writeFile(refuse, 'not yet');
    const [first, second] = [fileRecord(files, 'first', refuse), fileRecord(files, 'second')];
    const left = await makerGone(await runningIn(root, ours));
    for (const record of [first, second]) await writeFile(record.place.path ?? '', 'made by the gone run');
    const list = join(runFolder(left.run), APPLIED);
    await writeFile(list, `${appliedText([{ ...first, state: 'applied' }, { ...second, state: 'applied' }])}{"descr`);
    await expect(sweep(root, ours)).rejects.toThrow('says not yet');
    expect(existsSync(second.place.path ?? '')).toBe(false);
    expect(await readFile(list, 'utf8')).not.toContain('{"descr{');
    await rm(refuse);
    await sweep(root, ours);
    expect(existsSync(first.place.path ?? '')).toBe(false);
    expect(existsSync(runFolder(left.run))).toBe(false);
  });

  it('never takes a checkout for gone because its name was cut short, and says the name was cut for the gone run it takes', async () => {
    const root = await folder();
    const [ours, other] = [await folder(), await folder()];
    const left = await makerGone(await runningIn(root, other));
    for (const cut of ['', other.slice(0, -4)]) {
      await mkdir(runFolder(left.run), { recursive: true });
      await writeFile(join(checkoutFolder(root, other), CHECKOUT_FILE), cut);
      expect(await sweep(root, ours)).toContain(`removed the folder of gone test run ${left.run.pid} of a checkout whose name was cut short, as by a power cut: ${runFolder(left.run)}`);
      expect(existsSync(checkoutFolder(root, other))).toBe(true);
    }
  });

  it('takes a gone run whose checkout folder names no checkout, saying so', async () => {
    const root = await folder();
    const ours = await folder();
    const unnamed = join(root, 'a1b2c3d4e5f6', '4194305');
    await mkdir(unnamed, { recursive: true });
    const said = await sweep(root, ours);
    expect(existsSync(unnamed)).toBe(false);
    expect(said).toContain(`removed the folder of gone test run 4194305 of a checkout its folder does not name: ${unnamed}`);
  });

  it('names a checkout\'s folder by the checkout another root\'s folder of it names, when its own names none', async () => {
    const [root, disk] = [await folder(), await folder()];
    const [ours, other] = [await folder(), await folder()];
    const left = await makerGone(await runningIn(disk, other));
    const unnamed = join(checkoutFolder(root, other), String(left.run.pid));
    await mkdir(unnamed, { recursive: true });
    const reporter = memoryReporter();
    await runSteps([leftoversStep(await runOf(process.pid, root, ours), { alsoIn: [disk] })], ctx, reporter);
    expect(reporter.linesOf('leftovers')).toContain(`removed the folder of gone test run ${left.run.pid} of ${other}: ${unnamed}`);
  });

  it('refuses a gone run\'s folder this user may not remove, naming it and how to remove it', async () => {
    const root = await folder();
    const ours = await folder();
    const other = await folder();
    const left = await makerGone(await runningIn(root, other));
    const locked = join(runFolder(left.run), 'made-by-another-user');
    await mkdir(join(locked, 'inside'), { recursive: true });
    await chmod(locked, 0o555);
    try {
      await expect(sweep(root, ours)).rejects.toThrow(`the folder of gone test run ${left.run.pid} of ${other} holds what this user may not remove: remove it with sudo rm -rf ${runFolder(left.run)}`);
    } finally {
      await chmod(locked, 0o755);
    }
  });

  it('leaves the processes of another checkout\'s gone run whose runs are kept where it does not sweep, as another test\'s private world', async () => {
    const [root, elsewhere] = [await folder(), await folder()];
    const [ours, other] = [await folder(), await folder()];
    const theirs = await makerGone(await runningIn(elsewhere, other));
    await sweep(root, ours);
    expect(stillRunning(theirs.worker)).toBe(true);
    expect(existsSync(runFolder(theirs.run))).toBe(true);
  });

  it('leaves a synthetic gone run of another root alone even after its fake checkout is deleted, while a sweep of that root still takes it', async () => {
    const [rootA, rootB] = [await folder(), await folder()];
    const [oursA, oursB, deleted] = [await folder(), await folder(), await folder()];
    const left = await makerGone(await runningIn(rootA, deleted));
    await rm(deleted, { recursive: true });
    expect(await sweep(rootB, oursB)).toEqual([]);
    expect(stillRunning(left.worker)).toBe(true);
    expect(existsSync(checkoutFolder(rootA, deleted))).toBe(true);
    const said = await sweep(rootA, oursA);
    await ended(left.worker);
    expect(left.worker.signalCode).toBe('SIGKILL');
    expect(existsSync(checkoutFolder(rootA, deleted))).toBe(false);
    expect(said).toEqual(expect.arrayContaining(goneCheckoutLines(left, deleted)));
  });
});
