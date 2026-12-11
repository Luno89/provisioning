import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SHARED_VARIABLE, sharedTmp } from '@koala/engine-core/testing/shared';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { composeStep, localCommands, removeSteps, runSteps, untilFound, waiting } from '@koala/provision';
import { COMPOSE, containersOn, memoryReporter, stepFailureOf, THIS_CHECKOUT, throwawayLabels } from '@koala/provision/testing';
import { pathToFileURL } from 'node:url';
import { failingRecord, fileRecord, gatedRecord } from './world-test-steps.js';
import { applyWorld, startWorld } from './world-setup.js';
import { testMongoPlace } from './mongo-place.js';
import { goneRunsOf, leftoversStep, type LeftoversOptions } from './leftovers.js';
import { APPLIED, appliedText, RECORD } from '../src/applied.js';
import { checkoutFolder } from '../src/run.js';
import { mongo as mongoDependency, mongodRuns, mongoProcess, mongoProcessStep } from '../src/mongo/index.js';
import { appliedOf, appliedStep, descriptionOf, DISK_TESTS, recordOf, registerDescription, RUN_VARIABLE, runEnv, runFolder, runFolderStep, runOf, runStamp, sameRecord, stepOf, TESTS_FOLDER, vmFolderOf, type Recorded, type StepRecord, type TestRun, type WorldContext } from '../src/index.js';

const children: ChildProcess[] = [];
const folders: string[] = [];
const stacks: string[] = [];
afterEach(async () => {
  for (const project of stacks.splice(0)) await containersOn(ctx.commands).removeProject(project);
  for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

const ctx = { commands: localCommands(process.env) };
const quiet = { line: () => undefined };

async function made(prefix: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), prefix));
  folders.push(folder);
  return folder;
}

function sleeper(env: Record<string, string> = {}, cwd?: string, argv0?: string): ChildProcess {
  const { [RUN_VARIABLE]: _outer, ...outside } = process.env;
  const child = spawn('sleep', ['infinity'], { env: { ...outside, ...env }, stdio: 'ignore', ...(cwd ? { cwd } : {}), ...(argv0 ? { argv0 } : {}) });
  children.push(child);
  return child;
}

const ended = (child: ChildProcess): Promise<void> => (child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((done) => child.once('exit', () => done())));

async function runningIn(root: string, checkout: string): Promise<{ run: TestRun; maker: ChildProcess; worker: ChildProcess }> {
  const maker = sleeper();
  const run = await runOf(maker.pid!, root, checkout);
  await runSteps([runFolderStep(run)], ctx, memoryReporter());
  await writeFile(join(runFolder(run), 'mongo-data'), 'written by the run');
  return { run, maker, worker: sleeper(runEnv(run)) };
}

async function world(): Promise<{ root: string; checkout: string; ours: TestRun }> {
  const root = await made('koala-tests-root-');
  const checkout = await made('koala-checkout-');
  return { root, checkout, ours: await runOf(process.pid, root, checkout) };
}

const sweep = async (run: TestRun, options: LeftoversOptions = {}) => {
  const reporter = memoryReporter();
  await runSteps([leftoversStep(run, options)], ctx, reporter);
  return reporter.linesOf('leftovers');
};

describe('a test run owns its folder', () => {
  it('makes it under the root, its checkout and its pid, and its removal takes it away', async () => {
    const { ours } = await world();
    await runSteps([runFolderStep(ours)], ctx, memoryReporter());
    expect(runFolder(ours).startsWith(join(ours.root))).toBe(true);
    expect(runFolder(ours).endsWith(`/${process.pid}`)).toBe(true);
    expect(existsSync(runFolder(ours))).toBe(true);
    await removeSteps([runFolderStep(ours)], ctx, memoryReporter());
    expect(existsSync(runFolder(ours))).toBe(false);
  });
});

describe('the leftovers of this checkout\'s gone runs', () => {
  it('are removed when the run that made them was killed: its folder and the processes it started, each named', async () => {
    const { root, checkout, ours } = await world();
    const killed = await runningIn(root, checkout);
    killed.maker.kill('SIGKILL');
    await ended(killed.maker);
    const said = await sweep(ours);
    await ended(killed.worker);
    expect(existsSync(runFolder(killed.run))).toBe(false);
    expect(killed.worker.signalCode).toBe('SIGKILL');
    expect(said).toEqual(expect.arrayContaining([`removed the folder of gone test run ${killed.run.pid}: ${runFolder(killed.run)}`, `stopped process ${killed.worker.pid} (sleep infinity), left by gone test run ${killed.run.pid}`]));
  });

  it('are removed from every place the world keeps runs, the disk its VMs are on included, and a run still going keeps its own there', async () => {
    const { root, checkout, ours } = await world();
    const disk = await made('koala-tests-disk-');
    const killed = await runningIn(root, checkout);
    const busy = await runningIn(root, checkout);
    for (const each of [killed, busy]) {
      await runSteps([runFolderStep({ ...each.run, root: disk })], ctx, memoryReporter());
      await writeFile(join(runFolder({ ...each.run, root: disk }), 'disk.qcow2'), 'a VM disk');
    }
    killed.maker.kill('SIGKILL');
    await ended(killed.maker);
    const reporter = memoryReporter();
    await runSteps([leftoversStep(ours, { alsoIn: [disk] })], ctx, reporter);
    expect(existsSync(runFolder({ ...killed.run, root: disk }))).toBe(false);
    expect(existsSync(join(runFolder({ ...busy.run, root: disk }), 'disk.qcow2'))).toBe(true);
    expect(reporter.linesOf('leftovers')).toContain(`removed the folder of gone test run ${killed.run.pid}: ${runFolder({ ...killed.run, root: disk })}`);
  });

  it('give the folder a VM of this run is made in, on the disk the world keeps for VMs, and refuse a VM outside a test run', async () => {
    const { checkout, ours } = await world();
    const disk = await made('koala-tests-disk-');
    expect(vmFolderOf(runEnv(ours), disk)).toBe(join(runFolder({ ...ours, root: disk }), 'vms'));
    expect(() => vmFolderOf({}, disk)).toThrow(/only inside a test run/);
    expect(checkout).toBe(ours.checkout);
  });

  it('leave a run that is still going alone, its folder and its processes', async () => {
    const { root, checkout, ours } = await world();
    const busy = await runningIn(root, checkout);
    expect(await sweep(ours)).toEqual([]);
    expect(existsSync(join(runFolder(busy.run), 'mongo-data'))).toBe(true);
    expect(busy.worker.exitCode === null && busy.worker.signalCode === null).toBe(true);
  });

  it('take a folder whose pid now belongs to another process as gone', async () => {
    const { root, checkout, ours } = await world();
    const reused = sleeper();
    const run = { ...(await runOf(reused.pid!, root, checkout)), started: 'an earlier start' };
    await runSteps([runFolderStep(run)], ctx, memoryReporter());
    await sweep(ours);
    expect(existsSync(runFolder(run))).toBe(false);
  });

  it('leave another checkout\'s gone run to that checkout, and remove the runs of a checkout that is gone', async () => {
    const { root, checkout, ours } = await world();
    const other = await made('koala-checkout-other-');
    const deleted = await made('koala-checkout-deleted-');
    const theirs = await runningIn(root, other);
    const orphaned = await runningIn(root, deleted);
    for (const gone of [theirs, orphaned]) { gone.maker.kill('SIGKILL'); await ended(gone.maker); }
    await rm(deleted, { recursive: true });
    await sweep(ours);
    await ended(orphaned.worker);
    expect(existsSync(runFolder(theirs.run))).toBe(true);
    expect(theirs.worker.exitCode === null && theirs.worker.signalCode === null).toBe(true);
    expect(existsSync(runFolder(orphaned.run))).toBe(false);
    expect(orphaned.worker.signalCode).toBe('SIGKILL');
    expect(checkout).not.toBe(other);
  });

  it('stop a test process whose worktree was deleted under it', async () => {
    const { ours } = await world();
    const worktree = await made('koala-worktree-');
    await mkdir(join(worktree, 'apps'));
    const stranded = sleeper({}, join(worktree, 'apps'), 'node vitest');
    await untilFound('the stranded process to run as vitest', async () => {
      const cmdline = (await readFile(`/proc/${stranded.pid}/cmdline`, 'utf8')).split('\0').join(' ');
      return cmdline.includes('vitest') ? true : waiting(`it runs as ${cmdline}`);
    });
    await rm(worktree, { recursive: true });
    const said = await sweep(ours);
    await ended(stranded);
    expect(stranded.signalCode).toBe('SIGKILL');
    expect(said.some((line) => line.startsWith(`stopped process ${stranded.pid} (node vitest infinity), whose worktree ${join(worktree, 'apps')} is gone`))).toBe(true);
  });
});

describe('what a run applied', () => {
  it('is removed by the next run when the run was killed after its second of three applies: the two, the last first, each said', async () => {
    const { root, checkout, ours } = await world();
    const files = await made('koala-world-files-');
    const killed = await runningIn(root, checkout);
    const [first, second, third] = ['first', 'second', 'third'].map((name) => fileRecord(files, name)) as [StepRecord, StepRecord, StepRecord];
    await runSteps(await Promise.all([first, second].map((record) => appliedStep(killed.run, record))), ctx, memoryReporter());
    expect(await appliedOf(runFolder(killed.run))).toEqual([{ ...first, state: 'applied' }, { ...second, state: 'applied' }]);
    killed.maker.kill('SIGKILL');
    await ended(killed.maker);
    const said = await sweep(ours);
    expect(existsSync(third.place.path ?? '')).toBe(false);
    expect(existsSync(first.place.path ?? '')).toBe(false);
    expect(existsSync(second.place.path ?? '')).toBe(false);
    expect(existsSync(runFolder(killed.run))).toBe(false);
    const applied = said.filter((line) => !line.startsWith('stopped process'));
    expect(applied).toEqual([
      `removed ${second.place.path ?? ''}`,
      `removed ${first.place.path ?? ''}`,
      `removed what gone test run ${killed.run.pid} applied, the last first: the test file ${second.place.path ?? ''}, the test file ${first.place.path ?? ''}`,
      `removed the folder of gone test run ${killed.run.pid}: ${runFolder(killed.run)}`,
    ]);
  });

  it('is removed by the run itself when it ends, and a removal that fails keeps the run\'s folder and its list for the next run', async () => {
    const { root, checkout, ours } = await world();
    const files = await made('koala-world-files-');
    const refuse = join(files, 'refuse');
    await writeFile(refuse, 'not yet');
    const ending = await runningIn(root, checkout);
    const kept = fileRecord(files, 'kept', refuse);
    const gone = fileRecord(files, 'gone');
    const steps = [runFolderStep(ending.run), await appliedStep(ending.run, kept), await appliedStep(ending.run, gone)];
    await runSteps(steps, ctx, memoryReporter());
    const reporter = memoryReporter();
    await expect(removeSteps(steps, ctx, reporter)).rejects.toThrow(/says not yet/);
    expect(existsSync(gone.place.path ?? '')).toBe(false);
    expect(existsSync(kept.place.path ?? '')).toBe(true);
    expect(await appliedOf(runFolder(ending.run))).toEqual([{ ...kept, state: 'applied' }]);
    const refused = reporter.reported.find((entry) => entry.kind === 'failed' && entry.id === 'run-folder');
    expect(refused?.kind === 'failed' ? refused.why : 'the run folder was removed').toContain(`still holds what test run ${ending.run.pid} applied: the test file ${kept.place.path ?? ''}`);
    await rm(refuse);
    ending.maker.kill('SIGKILL');
    await ended(ending.maker);
    await sweep(ours);
    expect(existsSync(kept.place.path ?? '')).toBe(false);
    expect(existsSync(runFolder(ending.run))).toBe(false);
  });

  it('cannot be removed with a description no one registered, and says so rather than dropping it', async () => {
    const { root, checkout, ours } = await world();
    const killed = await runningIn(root, checkout);
    await writeFile(join(runFolder(killed.run), 'applied.json'), `${JSON.stringify({ description: 'never-registered', module: '@koala/environments/mongo', place: { path: '/nowhere' } })}\n`);
    killed.maker.kill('SIGKILL');
    await ended(killed.maker);
    const reporter = memoryReporter();
    await expect(runSteps([leftoversStep(ours)], ctx, reporter)).rejects.toThrow(`no description never-registered is registered here: run from a checkout that registers never-registered, or remove ${runFolder(killed.run)}`);
    expect(existsSync(join(runFolder(killed.run), 'applied.json'))).toBe(true);
  });

  it('removes what a killed run recorded with a dependency this process never loaded, loading the package module its record names', async () => {
    const { root, checkout, ours } = await world();
    const killed = await runningIn(root, checkout);
    const folder = join(await made('koala-on-demand-'), 'temporal');
    await mkdir(folder);
    await writeFile(join(folder, 'temporal.db'), 'left by a killed run');
    const port = String(await portToHandOn());
    expect(descriptionOf('temporal')).toBeUndefined();
    await writeFile(join(runFolder(killed.run), 'applied.json'), `${JSON.stringify({ description: 'temporal', module: '@koala/environments/temporal', place: { binary: '/nowhere/temporal', folder, port, front: String(await portToHandOn()) }, state: 'applied' })}\n`);
    killed.maker.kill('SIGKILL');
    await ended(killed.maker);
    await sweep(ours);
    expect(descriptionOf('temporal')).toBeDefined();
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(runFolder(killed.run))).toBe(false);
  });

  it('cannot be removed when its record names a module outside the package\'s dependency modules, loads nothing, and says where and what to do', async () => {
    const { root, checkout, ours } = await world();
    const killed = await runningIn(root, checkout);
    const module = pathToFileURL(join(import.meta.dirname, 'fixtures', 'must-not-load.ts')).href;
    await writeFile(join(runFolder(killed.run), 'applied.json'), `${JSON.stringify({ description: 'must-not-load', module, place: { path: '/nowhere' }, state: 'applied' })}\n`);
    killed.maker.kill('SIGKILL');
    await ended(killed.maker);
    const failure = await stepFailureOf(runSteps([leftoversStep(ours)], ctx, memoryReporter()));
    expect(failure.why).toContain(`left must-not-load ({"path":"/nowhere"}) in ${join(runFolder(killed.run), 'applied.json')}, naming its module ${module}, which is not one of @koala/environments' dependency modules, so it is not loaded: remove ${runFolder(killed.run)}`);
    expect(descriptionOf('must-not-load')).toBeUndefined();
    expect(existsSync(join(runFolder(killed.run), 'applied.json'))).toBe(true);
  });

  it('cannot be removed when its record names no module, and says where and what to do', async () => {
    const { root, checkout, ours } = await world();
    const killed = await runningIn(root, checkout);
    await writeFile(join(runFolder(killed.run), 'applied.json'), `${JSON.stringify({ description: 'test-file', place: { path: '/nowhere' }, state: 'applied' })}\n`);
    killed.maker.kill('SIGKILL');
    await ended(killed.maker);
    const failure = await stepFailureOf(runSteps([leftoversStep(ours)], ctx, memoryReporter()));
    expect(failure.why).toContain(`left test-file ({"path":"/nowhere"}) in ${join(runFolder(killed.run), 'applied.json')}, naming no module, so the dependency it was applied with is not known: remove ${runFolder(killed.run)}`);
    expect(existsSync(join(runFolder(killed.run), 'applied.json'))).toBe(true);
  });

  it('cannot be removed when its record names a module that does not exist, and says which, where and what to do rather than dropping it', async () => {
    const { root, checkout, ours } = await world();
    const killed = await runningIn(root, checkout);
    await writeFile(join(runFolder(killed.run), 'applied.json'), `${JSON.stringify({ description: 'gone-dependency', module: '@koala/environments/never-was', place: { path: '/nowhere' }, state: 'applied' })}\n`);
    killed.maker.kill('SIGKILL');
    await ended(killed.maker);
    const failure = await stepFailureOf(runSteps([leftoversStep(ours)], ctx, memoryReporter()));
    expect(failure.why).toContain(`left gone-dependency ({"path":"/nowhere"}) in ${join(runFolder(killed.run), 'applied.json')}, naming its module @koala/environments/never-was, which cannot be loaded`);
    expect(failure.why).toContain(`run from a checkout that has @koala/environments/never-was, or remove ${runFolder(killed.run)}`);
    expect(existsSync(join(runFolder(killed.run), 'applied.json'))).toBe(true);
  });

  it('removes what a killed run of another workspace recorded as the Mongo it applied: its mongod stopped, its folder gone', async () => {
    const { root, checkout, ours } = await world();
    const killed = await runningIn(root, checkout);
    const place = await testMongoPlace(join(await made('koala-recorded-mongo-'), 'mongo'));
    const mongo = mongoProcess(place);
    await mongo.start({}, { line: () => undefined });
    const pid = mongo.pid();
    await writeFile(join(runFolder(killed.run), 'applied.json'), `${JSON.stringify({ ...recordOf(mongoDependency, place), state: 'applied' })}\n`);
    killed.maker.kill('SIGKILL');
    await ended(killed.maker);
    await sweep(ours);
    expect(await mongodRuns(pid)).toBe(false);
    expect(existsSync(place.dbPath)).toBe(false);
    expect(existsSync(runFolder(killed.run))).toBe(false);
  });

  it('is removed by the next run when a run is killed during an apply, the step it was applying included, and a sweep that fails partway keeps only what is left', async () => {
    const { root, checkout, ours } = await world();
    const files = await made('koala-world-files-');
    const refuse = join(files, 'refuse');
    await writeFile(refuse, 'not yet');
    const { [RUN_VARIABLE]: _outer, ...outside } = process.env;
    const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), join(import.meta.dirname, 'world.fixture-program.ts'), root, checkout, files], { env: outside, stdio: 'ignore' });
    children.push(child);
    const folder = runFolder({ ...ours, pid: child.pid! });
    const first = fileRecord(files, 'first');
    const second = gatedRecord(files, 'second');
    const third = fileRecord(files, 'third');
    const applyingSecond = (list: Recorded[]): boolean => list.some((one) => sameRecord(one, second) && one.state === 'applying');
    const recorded = await untilFound('the child to record the step it is applying', async () => {
      const list = await appliedOf(folder);
      return applyingSecond(list) ? list : waiting(`it recorded ${JSON.stringify(list)}`);
    }, async () => {
      if (child.exitCode !== null || child.signalCode !== null) return `the child ended (${child.exitCode ?? child.signalCode ?? ''}) before applying`;
      if (!existsSync(second.place.path ?? '')) return undefined;
      const list = await appliedOf(folder);
      return applyingSecond(list) ? undefined : `the child is applying ${second.place.path ?? ''} with it not recorded as applying: ${JSON.stringify(list)}`;
    });
    expect(recorded).toEqual([{ ...first, state: 'applied' }, { ...second, state: 'applying' }]);
    expect(existsSync(second.place.path ?? '')).toBe(true);
    child.kill('SIGKILL');
    await ended(child);
    const half = { ...first, place: { ...first.place, refuse } };
    await writeFile(join(folder, APPLIED), appliedText([{ ...half, state: 'applied' }, { ...second, state: 'applying' }]));
    await expect(sweep(ours)).rejects.toThrow(/says not yet/);
    expect(existsSync(second.place.path ?? '')).toBe(false);
    expect(await appliedOf(folder)).toEqual([{ ...half, state: 'applied' }]);
    await rm(refuse);
    const said = await sweep(ours);
    expect(existsSync(first.place.path ?? '')).toBe(false);
    expect(existsSync(third.place.path ?? '')).toBe(false);
    expect(existsSync(folder)).toBe(false);
    expect(said).toContain(`removed what gone test run ${child.pid} applied, the last first: the test file ${first.place.path ?? ''}`);
  });

  it('says a description\'s remove must succeed when what it makes is absent, when removing a step a killed run was applying fails', async () => {
    const { root, checkout, ours } = await world();
    const files = await made('koala-world-files-');
    const refuse = join(files, 'refuse');
    await writeFile(refuse, 'not yet');
    const killed = await runningIn(root, checkout);
    await writeFile(join(runFolder(killed.run), 'applied.json'), `${JSON.stringify({ ...fileRecord(files, 'never-made', refuse), state: 'applying' })}\n`);
    killed.maker.kill('SIGKILL');
    await ended(killed.maker);
    await expect(sweep(ours)).rejects.toThrow(`gone test run ${killed.run.pid} was killed while applying the test file ${join(files, 'never-made')}, and its remove failed: ${refuse} says not yet; a description's remove must succeed when what it makes is absent or half made`);
  });
});

const DEAD_PID = 2_000_000_000;

async function goneRunIn(root: string, checkout: string, records: readonly StepRecord[]): Promise<string> {
  const path = join(checkoutFolder(root, checkout), String(DEAD_PID));
  await mkdir(path, { recursive: true });
  await writeFile(join(path, RECORD), JSON.stringify({ pid: DEAD_PID, started: '1' }));
  await writeFile(join(path, APPLIED), appliedText(records.map((record) => ({ ...record, state: 'applied' as const }))));
  return path;
}

describe('the plan a world says', () => {
  const unregistered: StepRecord = { description: 'plan-never-registered', module: '@koala/environments/mongo', place: { name: 'x' } };

  async function privateWorld(): Promise<{ outer: string; disk: string; said: string[]; env: NodeJS.ProcessEnv; gonePath(records: readonly StepRecord[]): Promise<string> }> {
    const outer = await made('koala-plan-outer-');
    const disk = await made('koala-plan-disk-');
    return { outer, disk, said: [], env: {}, gonePath: (records) => goneRunIn(join(outer, TESTS_FOLDER), THIS_CHECKOUT, records) };
  }

  it('makes and sweeps its run folders only under the roots it is given: its plan names no folder under either shared root, and a gone run planted in each private root is the one it plans', async () => {
    const { outer, disk, env, said, gonePath } = await privateWorld();
    const tmpRun = await gonePath([]);
    const diskRun = await goneRunIn(disk, THIS_CHECKOUT, []);
    const remove = await startWorld({ outer, disk, env, say: (text) => said.push(text) });
    const plan = said.join('\n');
    const own = [join(outer, TESTS_FOLDER), disk].map((root) => runFolder({ root, checkout: THIS_CHECKOUT, pid: process.pid, started: '' }));
    for (const folder of own) expect(plan).toContain(folder);
    for (const shared of [join(tmpdir(), TESTS_FOLDER), DISK_TESTS]) expect(plan).not.toContain(`${shared}/`);
    expect(plan).toContain(`${tmpRun} is left behind`);
    expect(plan).toContain(`${diskRun} is left behind`);
    expect(env.TMPDIR).toBe(own[0]);
    expect(process.env.TMPDIR).not.toBe(own[0]);
    await remove();
    expect(own.some((folder) => existsSync(folder))).toBe(false);
  });

  it('makes a run started inside another run\'s folder under the same root, never a root nested in the run\'s folder', async () => {
    const { outer, disk } = await privateWorld();
    const parent = runFolder({ root: join(outer, TESTS_FOLDER), checkout: THIS_CHECKOUT, pid: 1, started: '' });
    const env: NodeJS.ProcessEnv = { TMPDIR: parent, [SHARED_VARIABLE]: outer };
    const remove = await startWorld({ sweep: false, disk, env, say: () => undefined });
    expect(env.TMPDIR).toBe(runFolder({ root: join(outer, TESTS_FOLDER), checkout: THIS_CHECKOUT, pid: process.pid, started: '' }));
    expect(env.TMPDIR!.slice(join(outer, TESTS_FOLDER).length)).not.toContain(TESTS_FOLDER);
    await remove();
  });

  it('plans a gone run\'s folder exactly when the sweep removes it: this checkout\'s, a gone checkout\'s, and not a live checkout\'s', async () => {
    const root = await made('koala-same-roots-');
    const checkout = await made('koala-same-checkout-');
    const live = await made('koala-same-live-');
    const goneCheckout = join(await made('koala-same-gone-'), 'never');
    const ours = await runOf(process.pid, root, checkout);
    const paths = {
      sameCheckout: await goneRunIn(root, checkout, []),
      goneCheckout: await goneRunIn(root, goneCheckout, []),
      liveCheckout: await goneRunIn(root, live, []),
    };
    await mkdir(checkoutFolder(root, goneCheckout), { recursive: true });
    await writeFile(join(checkoutFolder(root, goneCheckout), 'checkout'), goneCheckout);
    await writeFile(join(checkoutFolder(root, live), 'checkout'), live);
    await writeFile(join(root, 'timed-run.holder.json'), '{}');
    const planned = (await goneRunsOf(ours, [root])).map((one) => one.path).sort();
    await sweep(ours);
    const removed = Object.values(paths).filter((path) => !existsSync(path)).sort();
    expect(planned).toEqual(removed);
    expect(planned).toEqual([paths.goneCheckout, paths.sameCheckout].sort());
    expect(existsSync(paths.liveCheckout)).toBe(true);
  });

  it('leaves a gone run out of what a world without the sweep plans, and does not refuse on its unregistered record', async () => {
    const { outer, disk, env, said, gonePath } = await privateWorld();
    await gonePath([unregistered]);
    const remove = await startWorld({ sweep: false, outer, disk, env, say: (text) => said.push(text) });
    await remove();
    expect(said.join('\n')).not.toContain('left by gone test run');
  });

  it('shows each leftover of a gone run once when the sweep is in the world: its own line and its folder, not also the leftovers step', async () => {
    const { outer, disk, env, said, gonePath } = await privateWorld();
    const record = fileRecord(await made('koala-plan-left-'), 'left');
    await writeFile(record.place.path ?? '', 'left by a gone run');
    const path = await gonePath([record]);
    const remove = await startWorld({ outer, disk, env, say: (text) => said.push(text) });
    await remove();
    const lines = said.join('\n').split('\n');
    const title = (await stepOf(record)).title;
    expect(lines.filter((line) => line === `- remove ${title}: left by gone test run ${DEAD_PID}`)).toHaveLength(1);
    expect(lines.filter((line) => line === `- remove the folder of gone test run ${DEAD_PID}: ${path} is left behind`)).toHaveLength(1);
    expect(lines.some((line) => line.includes("What this checkout's gone test runs left"))).toBe(false);
    expect(existsSync(record.place.path ?? '')).toBe(false);
  });

  it('lists a stray process the sweep stops, from the sweep\'s own decision, before stopping it', async () => {
    const { outer, disk, env, said, gonePath } = await privateWorld();
    await gonePath([]);
    const maker = sleeper();
    const run = await runOf(maker.pid!, join(outer, TESTS_FOLDER), THIS_CHECKOUT);
    await runSteps([runFolderStep(run)], ctx, memoryReporter());
    const worker = sleeper(runEnv(run));
    maker.kill('SIGKILL');
    await ended(maker);
    const remove = await startWorld({ outer, disk, env, say: (text) => said.push(text) });
    await ended(worker);
    await remove();
    expect(said.join('\n')).toContain(`- remove process ${worker.pid} (sleep infinity): left by gone test run ${maker.pid}`);
  });

  it('plans no gone run for a layer piece, which has no sweep, and does not refuse on its unregistered record', async () => {
    const root = await made('koala-pieces-gone-');
    const run = await runOf(process.pid, root, 'pieces-gone-checkout');
    await runSteps([runFolderStep(run)], ctx, memoryReporter());
    await goneRunIn(root, 'pieces-gone-checkout', [unregistered]);
    const record = fileRecord(await made('koala-pieces-gone-files-'), 'piece');
    const said: string[] = [];
    const remove = await applyWorld([{ record }], runEnv(run), root, (text) => said.push(text));
    expect(said).toEqual([`+ create ${(await stepOf(record)).title}: ${record.place.path ?? ''} is not made`]);
    await remove();
  });
});

describe('a piece a layer applies into its run', () => {
  it('is planned in lines said before any step applies', async () => {
    const root = await made('koala-planned-');
    const run = await runOf(process.pid, root, 'planned-checkout');
    await runSteps([runFolderStep(run)], ctx, memoryReporter());
    const record = fileRecord(await made('koala-planned-files-'), 'planned');
    const said: string[] = [];
    let saidWhenApplied: string[] = [];
    const held = await stepOf(record);
    const remove = await applyWorld([{ record, step: { ...held, apply: async (stepCtx, progress) => { saidWhenApplied = [...said]; await held.apply(stepCtx, progress); } } }], runEnv(run), root, (text) => said.push(text));
    expect(saidWhenApplied).toEqual([`+ create ${held.title}: ${record.place.path ?? ''} is not made`]);
    await remove();
  });

  it('is recorded in the run its process belongs to, and forgotten with what it made when the layer removes it', async () => {
    const root = await made('koala-pieces-');
    const run = await runOf(process.pid, root, 'pieces-checkout');
    await runSteps([runFolderStep(run)], ctx, memoryReporter());
    const record = fileRecord(await made('koala-piece-files-'), 'piece');
    const remove = await applyWorld([{ record }], runEnv(run), root);
    expect(existsSync(record.place.path ?? '')).toBe(true);
    expect(await appliedOf(runFolder(run))).toEqual([{ ...record, state: 'applied' }]);
    await remove();
    expect(existsSync(record.place.path ?? '')).toBe(false);
    expect(await appliedOf(runFolder(run))).toEqual([]);
  });

  it('applies the step the layer holds, so the layer can follow it, and records it under its description', async () => {
    const root = await made('koala-pieces-');
    const run = await runOf(process.pid, root, 'pieces-checkout');
    await runSteps([runFolderStep(run)], ctx, memoryReporter());
    const record = fileRecord(await made('koala-piece-files-'), 'held');
    const held = await stepOf(record);
    let applied = 0;
    const remove = await applyWorld([{ record, step: { ...held, apply: async (stepCtx, progress) => { applied += 1; await held.apply(stepCtx, progress); } } }], runEnv(run), root);
    expect(applied).toBe(1);
    expect(await appliedOf(runFolder(run))).toEqual([{ ...record, state: 'applied' }]);
    await remove();
    expect(await appliedOf(runFolder(run))).toEqual([]);
  });

  it('refuses a held step that is not the one its record describes', async () => {
    const root = await made('koala-pieces-');
    const run = await runOf(process.pid, root, 'pieces-checkout');
    await runSteps([runFolderStep(run)], ctx, memoryReporter());
    const files = await made('koala-piece-files-');
    const record = fileRecord(files, 'described');
    const other = await stepOf(fileRecord(files, 'other'));
    await expect(applyWorld([{ record, step: other }], runEnv(run), root)).rejects.toThrow(`the step held for test-file is ${other.id}, not test-file-described, the one its record describes`);
    expect(existsSync(join(files, 'other'))).toBe(false);
    expect(await appliedOf(runFolder(run))).toEqual([]);
  });

  it('that fails to apply is removed at once, half made, and leaves nothing in the run\'s list', async () => {
    const root = await made('koala-pieces-');
    const run = await runOf(process.pid, root, 'pieces-checkout');
    await runSteps([runFolderStep(run)], ctx, memoryReporter());
    const record = failingRecord(await made('koala-piece-files-'), 'half');
    await expect(applyWorld([{ record }], runEnv(run), root)).rejects.toThrow(`${record.place.path ?? ''} could not be finished`);
    expect(existsSync(record.place.path ?? '')).toBe(false);
    expect(await appliedOf(runFolder(run))).toEqual([]);
  });

  it('is refused outside a test run, and with a description no one registered, before anything is made', async () => {
    const root = await made('koala-pieces-');
    const record = fileRecord(await made('koala-piece-files-'), 'outside');
    await expect(applyWorld([{ record }], {}, root)).rejects.toThrow(`a world piece is applied only inside a test run, so a killed run's is found and removed: start it through npm run test:<suite> or a tier, which sets ${RUN_VARIABLE}`);
    const run = await runOf(process.pid, root, 'pieces-checkout');
    await runSteps([runFolderStep(run)], ctx, memoryReporter());
    await expect(applyWorld([{ record: { description: 'never-registered', module: '@koala/environments/mongo', place: {} } }], runEnv(run), root)).rejects.toThrow('no description never-registered is registered');
    expect(existsSync(record.place.path ?? '')).toBe(false);
    expect(await appliedOf(runFolder(run))).toEqual([]);
  });
});

describe('a run started under a run whose world is up', () => {
  it('makes a world of its own, so applying and removing its Mongo leaves the outer run\'s Mongo running', async () => {
    const outer = await made('koala-outer-run-');
    const disk = await made('koala-outer-disk-');
    const env: NodeJS.ProcessEnv = {};
    const removeWorld = await startWorld({ sweep: false, outer, disk, env, say: () => undefined });
    const place = await testMongoPlace(join(env.TMPDIR!, 'mongo'));
    const outerMongo = mongoProcess(place);
    const removeMongo = await applyWorld([{ record: recordOf(mongoDependency, place), step: mongoProcessStep<WorldContext>(outerMongo) }], env, disk, () => undefined);
    try {
      const inner = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), join(import.meta.dirname, 'world.inner-run.fixture-program.ts'), disk], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      children.push(inner);
      let said = '';
      inner.stdout!.on('data', (chunk: Buffer) => { said += chunk.toString(); });
      inner.stderr!.on('data', (chunk: Buffer) => { said += chunk.toString(); });
      const code = await new Promise<number | null>((done) => inner.once('close', done));
      expect(await mongodRuns(outerMongo.pid()), said).toBe(true);
      expect(code, said).toBe(0);
      expect(said.split('\n')).not.toContain(place.dbPath);
    } finally {
      await removeMongo();
      await removeWorld();
    }
  });
});

describe('two layers of one vitest, each with its world up in one run', () => {
  it('keep the run\'s folder until the last world ends, so a Mongo the other layer still runs is stopped whole, exiting cleanly, before its folder goes', async () => {
    const outer = await made('koala-two-layers-');
    const disk = await made('koala-two-layers-disk-');
    const env: NodeJS.ProcessEnv = {};
    const removeFirst = await startWorld({ sweep: false, outer, disk, env, say: () => undefined });
    const place = await testMongoPlace(join(env.TMPDIR!, 'mongo-component'));
    const first = mongoProcess(place);
    const removeMongo = await applyWorld([{ record: recordOf(mongoDependency, place), step: mongoProcessStep<WorldContext>(first) }], env, disk, () => undefined);
    const removeSecond = await startWorld({ sweep: false, outer, disk, env, say: () => undefined });
    const folder = env.TMPDIR!;
    const second = await removeSecond().then(() => 'ended', (err: unknown) => String(err));
    const kept = existsSync(place.dbPath);
    await removeMongo();
    expect(await first.ending!({})).toContain('mongod exited with 0');
    expect(kept).toBe(true);
    expect(second).toBe('ended');
    await removeFirst();
    expect(existsSync(folder)).toBe(false);
  });
});

describe('a description', () => {
  it('registered again as the same description changes nothing, and another under its id is refused', () => {
    const describe = (place: Record<string, string>) => ({ ...descriptionOf('test-file')!(fileRecord(place.folder ?? '', 'again').place) });
    registerDescription('test-registered-twice', describe);
    registerDescription('test-registered-twice', describe);
    expect(() => registerDescription('test-registered-twice', (place) => describe(place))).toThrow('a description test-registered-twice is registered already; each description is registered once');
  });
});

describe('a run\'s stamp', () => {
  it('is the same for every process of one run, differs between runs, fits a database name, and is refused outside a run', async () => {
    const run = await runOf(process.pid, '/runs', 'stamp-checkout');
    const other = { ...run, pid: run.pid + 1 };
    expect(runStamp(runEnv(run))).toBe(runStamp(runEnv(run)));
    expect(runStamp(runEnv(other))).not.toBe(runStamp(runEnv(run)));
    expect(runStamp(runEnv(run))).toMatch(/^k[0-9a-f]{8}$/);
    expect(() => runStamp({})).toThrow(`a run's stamp is known only inside a test run: start it through npm run test:<suite> or a tier, which sets ${RUN_VARIABLE}`);
  });
});

const pins = JSON.parse(await readFile(new URL('../../../dependencies.pins.json', import.meta.url), 'utf8')) as { components: Array<{ kind: string; name: string; version?: string }> };
const ALPINE = `alpine:${pins.components.find((pin) => pin.kind === 'image' && pin.name === 'alpine')?.version}`;

async function stackIn(run: TestRun): Promise<string> {
  const project = `koala-leftovers-${run.pid}-${process.pid}`;
  stacks.push(project);
  const folder = join(runFolder(run), 'koala-root-services-stack');
  await mkdir(folder);
  const file = join(folder, 'compose.yml');
  await writeFile(file, [
    'services:',
    '  idle:',
    `    image: ${ALPINE}`,
    '    command: ["sleep", "infinity"]',
    '    labels:',
    ...Object.entries(throwawayLabels(run.pid, run.checkout)).map(([key, value]) => `      ${key}: "${value}"`),
    '    volumes: ["kept:/kept"]',
    'volumes:',
    '  kept: {}',
    '',
  ].join('\n'));
  await runSteps([composeStep({ id: `idle-${project}`, title: `the idle stack ${project}`, compose: { program: [COMPOSE], files: [file], project }, answers: async () => ({ done: true }) })], ctx, memoryReporter());
  return project;
}

const docker = async (args: readonly string[]): Promise<string[]> => (await ctx.commands.run({ command: 'docker', args }, quiet)).stdout.split('\n').filter(Boolean);
const leftOf = async (project: string) => ({
  containers: await docker(['ps', '-a', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.Names}}']),
  networks: await docker(['network', 'ls', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.Name}}']),
  volumes: await docker(['volume', 'ls', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.Name}}']),
});

describe('the compose stacks of gone runs', () => {
  it('are taken down with their networks and volumes when the run that made them is gone, and a run still going keeps its own', async () => {
    const { root, checkout, ours } = await world();
    const killed = await runningIn(root, checkout);
    const busy = await runningIn(root, checkout);
    const leaked = await stackIn(killed.run);
    const kept = await stackIn(busy.run);
    killed.maker.kill('SIGKILL');
    await ended(killed.maker);
    const said = await sweep(ours, { containers: true });
    expect(await leftOf(leaked)).toEqual({ containers: [], networks: [], volumes: [] });
    expect((await leftOf(kept)).containers).toHaveLength(1);
    expect(said).toContain(`removed compose project ${leaked}, whose test run is gone, its containers, networks and volumes`);
  });

  it('leave another checkout\'s gone run to that checkout, and take down those of a checkout that is gone', async () => {
    const { root, ours } = await world();
    const other = await made('koala-checkout-other-');
    const deleted = await made('koala-checkout-deleted-');
    const theirs = await runningIn(root, other);
    const orphaned = await runningIn(root, deleted);
    const theirStack = await stackIn(theirs.run);
    const orphanedStack = await stackIn(orphaned.run);
    for (const gone of [theirs, orphaned]) { gone.maker.kill('SIGKILL'); await ended(gone.maker); }
    await rm(deleted, { recursive: true });
    const said = await sweep(ours, { containers: true });
    expect((await leftOf(theirStack)).containers).toHaveLength(1);
    expect(await leftOf(orphanedStack)).toEqual({ containers: [], networks: [], volumes: [] });
    expect(said).toContain(`removed compose project ${orphanedStack}, whose test run is gone, its containers, networks and volumes`);
  });
});

describe('what runs share', () => {
  it('keeps the ports runs hand on where every run sees them, outside this run\'s own folder', async () => {
    const port = await portToHandOn();
    expect(sharedTmp()).not.toBe(tmpdir());
    expect(existsSync(join(sharedTmp(), 'koala-ports', String(port)))).toBe(true);
    expect(existsSync(join(tmpdir(), 'koala-ports', String(port)))).toBe(false);
  });
});
