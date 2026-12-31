import { existsSync } from 'node:fs';
import { readdir, readFile, readlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { localCommands, removeSteps, runSteps, type CommandRunner, type Progress, type Reporter, type Step } from '@koala/provision';
import { containersOn } from '@koala/provision/testing';
import { CHECKOUT_FILE, forgetIn, leftAppliedOf, leftStepOf, LIST_CUT, mendApplied, RECORD_CUT, runIn, type Recorded } from '../src/applied.js';
import type { GoneRun, PlannedAction } from '../src/plan.js';
import type { RemovableWhenAbsent, WorldContext } from '../src/registry.js';
import { processEnded } from '../src/held.js';
import { duringSetupStep, namingSteps } from './setup-step.js';
import { alive, checkoutFolder, checkoutKey, gone, isCheckoutKey, notOurs, pidOfRunFolder, ranBy, readOr, statOf, sweeps, TEST_SWEEP_ROOT_VARIABLE, whoseGoneRun, type TestRun } from '../src/run.js';

const notARunFolder = (err: unknown): boolean => gone(err) || (err as NodeJS.ErrnoException).code === 'ENOTDIR';

export const LEFTOVERS_ID = 'leftovers';
const DELETED = ' (deleted)';

const envValue = (environ: string, name: string): string | undefined => {
  const entry = environ.split('\0').find((one) => one.startsWith(`${name}=`));
  return entry === undefined ? undefined : entry.slice(name.length + 1);
};

interface Leftover {
  said: string;
  plan?: { id: string; title: string; why: string };
  remove(progress: Progress): Promise<void>;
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

async function leftApplied({ path, whose, records }: GoneRun, ctx: WorldContext): Promise<Leftover[]> {
  const steps = await Promise.all(records.map((record) => leftStep(path, whose, record)));
  if (steps.length === 0) return [];
  return [{
    said: `removed what ${whose} applied, the last first: ${[...steps].reverse().map((step) => step.title).join(', ')}`,
    async remove(progress) {
      await mendApplied(path);
      await removeSteps(steps, ctx, forwarding(progress));
    },
  }];
}

export async function goneRuns(folder: string, whose: (pid: number) => string = (pid) => `gone test run ${pid}`): Promise<GoneRun[]> {
  const names = await readOr(() => readdir(folder), gone) ?? [];
  const found: GoneRun[] = [];
  for (const name of names) {
    const pid = pidOfRunFolder(name);
    if (pid === undefined) continue;
    const path = join(folder, name);
    const state = await runIn(path, pid);
    if (state === 'going') continue;
    const { records, cut } = await leftAppliedOf(path);
    const cuts = [...(state === 'gone' ? [] : [RECORD_CUT]), ...(cut ? [LIST_CUT] : [])];
    found.push({ pid, whose: `${whose(pid)}${cuts.length === 0 ? '' : ` (${cuts.join('; ')})`}`, path, records });
  }
  return found;
}

interface NamedCheckout { checkout: string | undefined; nameCut: boolean }
interface CheckoutFolder extends NamedCheckout { path: string }

async function checkoutNamed(key: string, roots: readonly string[]): Promise<NamedCheckout> {
  let nameCut = false;
  for (const root of roots) {
    const checkout = await readOr(() => readFile(join(root, key, CHECKOUT_FILE), 'utf8'), notARunFolder);
    if (checkout === undefined) continue;
    if (checkoutKey(checkout) === key) return { checkout, nameCut: false };
    nameCut = true;
  }
  return { checkout: undefined, nameCut };
}

async function checkoutFolders(run: TestRun, root: string, roots: readonly string[]): Promise<CheckoutFolder[]> {
  const own = checkoutKey(run.checkout);
  const found: CheckoutFolder[] = [];
  for (const entry of await readOr(() => readdir(root, { withFileTypes: true }), gone) ?? []) {
    if (!entry.isDirectory() || !isCheckoutKey(entry.name)) continue;
    found.push({ path: join(root, entry.name), ...(entry.name === own ? { checkout: run.checkout, nameCut: false } : await checkoutNamed(entry.name, [root, ...roots])) });
  }
  return found;
}

const whoseIn = (run: TestRun, checkout: string | undefined, nameCut = false) => (pid: number): string =>
  whoseGoneRun(pid, { own: run.checkout, checkout, there: checkout !== undefined && existsSync(checkout), nameCut });

export async function goneRunsOf(run: TestRun, roots: readonly string[]): Promise<GoneRun[]> {
  const found: GoneRun[] = [];
  for (const root of roots) {
    for (const { path, checkout, nameCut } of await checkoutFolders(run, root, roots)) found.push(...await goneRuns(path, whoseIn(run, checkout, nameCut)));
  }
  return found;
}

async function removedFolder(path: string, what: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true });
  } catch (err) {
    if (!['EACCES', 'EPERM'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
    throw new Error(`${what} holds what this user may not remove: remove it with sudo rm -rf ${path}`, { cause: err });
  }
}

async function anyRunGoing(folder: string): Promise<boolean> {
  for (const name of await readOr(() => readdir(folder), gone) ?? []) {
    const pid = pidOfRunFolder(name);
    if (pid !== undefined && await runIn(join(folder, name), pid) === 'going') return true;
  }
  return false;
}

async function goneCheckouts(run: TestRun, roots: readonly string[]): Promise<Leftover[]> {
  const found: Leftover[] = [];
  for (const root of roots) {
    for (const { path, checkout } of await checkoutFolders(run, root, roots)) {
      if (checkout === undefined || existsSync(checkout) || await anyRunGoing(path)) continue;
      found.push({
        said: `removed the folder of checkout ${checkout}, which is gone: ${path}`,
        plan: { id: `gone-checkout-${path}`, title: `the folder ${path} of checkout ${checkout}`, why: `${checkout} is gone and no run of it is going` },
        remove: () => removedFolder(path, `the folder of checkout ${checkout}, which is gone,`),
      });
    }
  }
  return found;
}

async function leftFolders(run: TestRun, roots: readonly string[], ctx: WorldContext): Promise<Leftover[]> {
  const found: Leftover[] = [];
  for (const one of await goneRunsOf(run, roots)) {
    found.push(...await leftApplied(one, ctx));
    found.push({ said: `removed the folder of ${one.whose}: ${one.path}`, remove: () => removedFolder(one.path, `the folder of ${one.whose}`) });
  }
  return found;
}

const keptIn = (roots: readonly string[], checkout: string): boolean => roots.some((root) => existsSync(checkoutFolder(root, checkout)));

const sweptHere = (run: TestRun, roots: readonly string[], checkout: string): boolean =>
  sweeps({ own: run.checkout, checkout, there: existsSync(checkout), kept: keptIn(roots, checkout) });

async function ancestors(): Promise<Set<number>> {
  const found = new Set<number>();
  for (let pid = process.pid; pid > 1 && !found.has(pid);) {
    found.add(pid);
    pid = (await statOf(pid))?.parent ?? 1;
  }
  return found;
}

async function why(run: TestRun, roots: readonly string[], pid: number): Promise<string | undefined> {
  const environ = await readOr(() => readFile(`/proc/${pid}/environ`, 'utf8'), notOurs);
  if (environ === undefined) return undefined;
  const syntheticRoot = envValue(environ, TEST_SWEEP_ROOT_VARIABLE);
  if (syntheticRoot !== undefined && !roots.includes(syntheticRoot)) return undefined;
  const maker = ranBy(environ);
  if (maker) {
    if (await alive(maker.pid, maker.started) || !sweptHere(run, roots, maker.checkout)) return undefined;
    return `left by ${whoseIn(run, maker.checkout)(maker.pid)}`;
  }
  const cwd = await readOr(() => readlink(`/proc/${pid}/cwd`), notOurs);
  const cmdline = await readOr(() => readFile(`/proc/${pid}/cmdline`, 'utf8'), notOurs);
  if (cwd?.endsWith(DELETED) && cmdline?.includes('vitest')) return `whose worktree ${cwd.slice(0, -DELETED.length)} is gone`;
  return undefined;
}

async function leftProcesses(run: TestRun, roots: readonly string[]): Promise<Leftover[]> {
  const spared = await ancestors();
  const found: Leftover[] = [];
  for (const name of await readdir('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (spared.has(pid) || pid === run.pid) continue;
    const reason = await why(run, roots, pid);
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

async function leftContainers(run: TestRun, roots: readonly string[], commands: CommandRunner): Promise<Leftover[]> {
  const containers = containersOn(commands);
  const ours = <T extends { pid: number; checkout: string }>(found: readonly T[]): T[] => found.filter((one) => sweptHere(run, roots, one.checkout));
  const projects = ours(await containers.throwawayOrphanProjects());
  const ofProjects = new Set(projects.flatMap((one) => one.containers));
  const whose = (one: { pid: number; checkout: string }): string => whoseIn(run, one.checkout)(one.pid);
  return [
    ...projects.map((one) => ({ said: `removed compose project ${one.project} of ${whose(one)}, its containers, networks and volumes`, plan: { id: `stray-project-${one.project}`, title: `compose project ${one.project}`, why: `left by ${whose(one)}` }, remove: () => containers.removeProject(one.project) })),
    ...ours(await containers.throwawayOrphans()).filter((one) => !ofProjects.has(one.name)).map((one) => ({ said: `removed throwaway container ${one.name} of ${whose(one)}`, plan: { id: `stray-container-${one.name}`, title: `throwaway container ${one.name}`, why: `left by ${whose(one)}` }, remove: () => containers.remove(one.name) })),
    ...ours(await containers.throwawayOrphanNetworks()).map((one) => ({ said: `removed throwaway network ${one.name} of ${whose(one)}`, plan: { id: `stray-network-${one.name}`, title: `throwaway network ${one.name}`, why: `left by ${whose(one)}` }, remove: () => containers.removeNetwork(one.name) })),
  ];
}

export interface LeftoversOptions {
  containers?: boolean;
  alsoIn?: readonly string[];
}

const rootsOf = (run: TestRun, options: LeftoversOptions): string[] => [run.root, ...(options.alsoIn ?? [])];

async function strays(run: TestRun, options: LeftoversOptions, ctx: WorldContext): Promise<{ processes: Leftover[]; containers: Leftover[] }> {
  const roots = rootsOf(run, options);
  return { processes: await leftProcesses(run, roots), containers: options.containers ? await leftContainers(run, roots, ctx.commands) : [] };
}

async function leftovers(run: TestRun, options: LeftoversOptions, ctx: WorldContext): Promise<Leftover[]> {
  const roots = rootsOf(run, options);
  const { processes, containers } = await strays(run, options, ctx);
  return [...processes, ...await leftFolders(run, roots, ctx), ...containers, ...await goneCheckouts(run, roots)];
}

export async function strayActions(run: TestRun, options: LeftoversOptions, ctx: WorldContext): Promise<PlannedAction[]> {
  const { processes, containers } = await strays(run, options, ctx);
  return [...processes, ...containers, ...await goneCheckouts(run, rootsOf(run, options))].flatMap((one) => (one.plan ? [{ ...one.plan, action: 'remove' as const }] : []));
}

export function leftoversStep(run: TestRun, options: LeftoversOptions = {}): Step<WorldContext> {
  return {
    id: LEFTOVERS_ID,
    title: `What gone test runs on this machine left${options.containers ? ', containers included' : ''}`,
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
