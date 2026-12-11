import { existsSync } from 'node:fs';
import { readdir, readFile, readlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { localCommands, removeSteps, runSteps, type CommandRunner, type Progress, type Reporter, type Step } from '@koala/provision';
import { containersOn } from '@koala/provision/testing';
import { appliedOf, CHECKOUT_FILE, forgetIn, leftStepOf, RECORD, type Recorded } from '../src/applied.js';
import type { GoneRun, PlannedAction } from '../src/plan.js';
import type { RemovableWhenAbsent, WorldContext } from '../src/registry.js';
import { processEnded } from '../src/held.js';
import { duringSetupStep, namingSteps } from './setup-step.js';
import { alive, checkoutFolder, checkoutKey, gone, notOurs, ranBy, readOr, statOf, type TestRun } from '../src/run.js';

const notARunFolder = (err: unknown): boolean => gone(err) || (err as NodeJS.ErrnoException).code === 'ENOTDIR';

export const LEFTOVERS_ID = 'leftovers';
const DELETED = ' (deleted)';

interface Leftover {
  said: string;
  plan?: { id: string; title: string; why: string };
  remove(progress: Progress): Promise<void>;
}

async function runOfFolder(folder: string, name: string): Promise<{ pid: number; started?: string } | undefined> {
  if (!/^\d+$/.test(name)) return undefined;
  const record = await readOr(() => readFile(join(folder, name, RECORD), 'utf8'), gone);
  return record === undefined ? { pid: Number(name) } : JSON.parse(record) as { pid: number; started: string };
}

const forwarding = (progress: Progress): Reporter => ({
  started: () => undefined,
  alreadyDone: () => undefined,
  line: (_step, text) => progress.line(text),
  done: () => undefined,
  failed: () => undefined,
});

async function leftStep(path: string, whose: string, record: Recorded): Promise<RemovableWhenAbsent> {
  const step = await leftStepOf(path, whose, record);
  return {
    ...step,
    async remove(ctx, progress) {
      try {
        await step.remove(ctx, progress);
      } catch (err) {
        if (record.state === 'applied') throw err;
        throw new Error(`${whose} was killed while applying ${step.title}, and its remove failed: ${err instanceof Error ? err.message : String(err)}; a description's remove must succeed when what it makes is absent or half made`, { cause: err });
      }
      await forgetIn(path, record);
    },
  };
}

async function leftApplied(path: string, whose: string, ctx: WorldContext): Promise<Leftover[]> {
  const steps = await Promise.all((await appliedOf(path)).map((record) => leftStep(path, whose, record)));
  if (steps.length === 0) return [];
  return [{
    said: `removed what ${whose} applied, the last first: ${[...steps].reverse().map((step) => step.title).join(', ')}`,
    remove: (progress) => removeSteps(steps, ctx, forwarding(progress)),
  }];
}

export async function goneRuns(folder: string, whose: (pid: number) => string = (pid) => `gone test run ${pid}`): Promise<GoneRun[]> {
  const names = await readOr(() => readdir(folder), gone) ?? [];
  const found: GoneRun[] = [];
  for (const name of names) {
    const owner = await runOfFolder(folder, name);
    if (!owner || await alive(owner.pid, owner.started)) continue;
    const path = join(folder, name);
    found.push({ pid: owner.pid, whose: whose(owner.pid), path, records: await appliedOf(path) });
  }
  return found;
}

export async function goneRunsOf(run: TestRun, roots: readonly string[]): Promise<GoneRun[]> {
  const found: GoneRun[] = [];
  for (const root of roots) {
    found.push(...await goneRuns(checkoutFolder(root, run.checkout)));
    const own = checkoutKey(run.checkout);
    for (const key of await readOr(() => readdir(root), gone) ?? []) {
      if (key === own) continue;
      const folder = join(root, key);
      const checkout = await readOr(() => readFile(join(folder, CHECKOUT_FILE), 'utf8'), notARunFolder);
      if (checkout === undefined || existsSync(checkout)) continue;
      found.push(...await goneRuns(folder, (pid) => `test run ${pid} of ${checkout}, a checkout that is gone`));
    }
  }
  return found;
}

async function leftFolders(run: TestRun, root: string, ctx: WorldContext): Promise<Leftover[]> {
  const found: Leftover[] = [];
  for (const one of await goneRunsOf(run, [root])) {
    found.push(...await leftApplied(one.path, one.whose, ctx));
    found.push({ said: `removed the folder of ${one.whose}: ${one.path}`, remove: async () => { await rm(one.path, { recursive: true, force: true }); } });
  }
  return found;
}

async function ancestors(): Promise<Set<number>> {
  const found = new Set<number>();
  for (let pid = process.pid; pid > 1 && !found.has(pid);) {
    found.add(pid);
    pid = (await statOf(pid))?.parent ?? 1;
  }
  return found;
}

async function why(run: TestRun, pid: number): Promise<string | undefined> {
  const environ = await readOr(() => readFile(`/proc/${pid}/environ`, 'utf8'), notOurs);
  if (environ === undefined) return undefined;
  const maker = ranBy(environ);
  if (maker) {
    if (maker.checkout === run.checkout && !(await alive(maker.pid, maker.started))) return `left by gone test run ${maker.pid}`;
    if (!existsSync(maker.checkout)) return `left by test run ${maker.pid} of ${maker.checkout}, a checkout that is gone`;
    return undefined;
  }
  const cwd = await readOr(() => readlink(`/proc/${pid}/cwd`), notOurs);
  const cmdline = await readOr(() => readFile(`/proc/${pid}/cmdline`, 'utf8'), notOurs);
  if (cwd?.endsWith(DELETED) && cmdline?.includes('vitest')) return `whose worktree ${cwd.slice(0, -DELETED.length)} is gone`;
  return undefined;
}

async function leftProcesses(run: TestRun): Promise<Leftover[]> {
  const spared = await ancestors();
  const found: Leftover[] = [];
  for (const name of await readdir('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (spared.has(pid) || pid === run.pid) continue;
    const reason = await why(run, pid);
    if (!reason) continue;
    const stat = await statOf(pid);
    const cmdline = (await readOr(() => readFile(`/proc/${pid}/cmdline`, 'utf8'), notOurs) ?? '').split('\0').filter(Boolean).join(' ');
    if (!stat) continue;
    found.push({
      said: `stopped process ${pid} (${cmdline}), ${reason}`,
      plan: { id: `stray-process-${pid}`, title: `process ${pid} (${cmdline})`, why: reason },
      async remove() {
        const ended = processEnded(pid, `process ${pid} (${cmdline})`);
        try {
          process.kill(pid, 'SIGKILL');
        } catch (err) {
          if (!gone(err)) throw err;
        }
        await ended;
      },
    });
  }
  return found;
}

async function leftContainers(run: TestRun, commands: CommandRunner): Promise<Leftover[]> {
  const containers = containersOn(commands);
  const projects = await containers.throwawayOrphanProjects(run.checkout);
  const ofProjects = new Set(projects.flatMap((one) => one.containers));
  return [
    ...projects.map(({ project }) => ({ said: `removed compose project ${project}, whose test run is gone, its containers, networks and volumes`, plan: { id: `stray-project-${project}`, title: `compose project ${project}`, why: 'its test run is gone' }, remove: () => containers.removeProject(project) })),
    ...(await containers.throwawayOrphans(run.checkout)).filter((name) => !ofProjects.has(name)).map((name) => ({ said: `removed throwaway container ${name}, whose test run is gone`, plan: { id: `stray-container-${name}`, title: `throwaway container ${name}`, why: 'its test run is gone' }, remove: () => containers.remove(name) })),
    ...(await containers.throwawayOrphanNetworks(run.checkout)).map((name) => ({ said: `removed throwaway network ${name}, whose test run is gone`, plan: { id: `stray-network-${name}`, title: `throwaway network ${name}`, why: 'its test run is gone' }, remove: () => containers.removeNetwork(name) })),
  ];
}

export interface LeftoversOptions {
  containers?: boolean;
  alsoIn?: readonly string[];
}

async function leftovers(run: TestRun, options: LeftoversOptions, ctx: WorldContext): Promise<Leftover[]> {
  const folders: Leftover[] = [];
  for (const root of [run.root, ...(options.alsoIn ?? [])]) folders.push(...await leftFolders(run, root, ctx));
  return [...await leftProcesses(run), ...folders, ...(options.containers ? await leftContainers(run, ctx.commands) : [])];
}

export async function strayActions(run: TestRun, options: LeftoversOptions, ctx: WorldContext): Promise<PlannedAction[]> {
  const strays = [...await leftProcesses(run), ...(options.containers ? await leftContainers(run, ctx.commands) : [])];
  return strays.flatMap((one) => (one.plan ? [{ ...one.plan, action: 'remove' as const }] : []));
}

export function leftoversStep(run: TestRun, options: LeftoversOptions = {}): Step<WorldContext> {
  return {
    id: LEFTOVERS_ID,
    title: `What this checkout's gone test runs left${options.containers ? ', containers included' : ''}`,
    async check(ctx) {
      const found = await leftovers(run, options, ctx);
      return found.length === 0 ? { done: true } : { done: false, why: `gone test runs left ${found.map((one) => one.said.replace(/^(removed|stopped) /, '')).join('; ')}` };
    },
    async apply(ctx, progress) {
      for (const leftover of await leftovers(run, options, ctx)) {
        await duringSetupStep(leftover.said.replace(/^(removed|stopped) /, ''), () => leftover.remove(progress));
        progress.line(leftover.said);
      }
    },
  };
}

export const SWEEP_STEP = 'the sweep of what gone test runs left';

export const sweepGoneRuns = (run: TestRun, options: LeftoversOptions, reporter: Reporter): Promise<void> =>
  duringSetupStep(SWEEP_STEP, () => runSteps([leftoversStep(run, options)], { commands: localCommands(process.env) }, namingSteps(reporter)));
