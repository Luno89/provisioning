import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sharedTmp } from '@koala/engine-core/testing/shared';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { composeCommand } from '../src/compose.js';
import { localCommands } from '../src/local-commands.js';
import { removeSteps, runSteps } from '../src/steps.js';
import { waiting, untilFound } from '@koala/engine-core/probed';
import { COMPOSE, containersOn } from './containers.js';
import { memoryReporter } from './memory-reporter.js';
import { leftoversStep, RUN_VARIABLE, runEnv, runFolder, runFolderStep, runOf, vmFolderOf, type LeftoversOptions, type TestRun } from './world.js';

const children: ChildProcess[] = [];
const folders: string[] = [];
const stacks: string[] = [];
afterEach(async () => {
  for (const project of stacks.splice(0)) await containersOn(ctx.commands).composeDown(project);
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
    '    volumes: ["kept:/kept"]',
    'volumes:',
    '  kept: {}',
    '',
  ].join('\n'));
  await ctx.commands.run(composeCommand({ program: [COMPOSE], files: [file], project }, ['up', '-d']), quiet);
  return project;
}

const docker = async (args: readonly string[]): Promise<string[]> => (await ctx.commands.run({ command: 'docker', args }, quiet)).stdout.split('\n').filter(Boolean);
const leftOf = async (project: string) => ({
  containers: await docker(['ps', '-a', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.Names}}']),
  networks: await docker(['network', 'ls', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.Name}}']),
  volumes: await docker(['volume', 'ls', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.Name}}']),
});

describe('the compose stacks of gone runs', () => {
  it('are taken down with their networks and volumes when the run whose folder holds their files is gone, and a run still going keeps its own', async () => {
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
    expect(existsSync(runFolder(killed.run))).toBe(false);
    expect(said).toContain(`removed compose project ${leaked}, left by gone test run ${killed.run.pid}`);
    expect(said.indexOf(`removed compose project ${leaked}, left by gone test run ${killed.run.pid}`)).toBeLessThan(said.findIndex((line) => line.startsWith(`removed the folder of gone test run ${killed.run.pid}`)));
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
    expect(said).toContain(`removed compose project ${orphanedStack}, left by test run ${orphaned.run.pid} of ${deleted}, a checkout that is gone`);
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
