import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { FAILED_FIRST, STOP_AT_FIRST, STOP_AT_FIRST_FLAG } from '../lib/at-once.js';
import { INTEGRATION_STEPS, startedByGate } from '../lib/gates.js';
import { aloneCommands, failedSaidOwed, layerOf, layerPlace } from '../lib/owed.js';
import { standingIn, type Standing } from '../lib/standing.js';
import type { Tier } from '../lib/timings.js';
import { holdTimedLock, timedLockFolder } from './timed-lock.js';

const ROOT = resolve(import.meta.dirname, '..', '..');
const TSX = join(ROOT, 'node_modules', '.bin', 'tsx');

export interface LongRun {
  what: string;
  asked: boolean;
  layers?: readonly Tier[] | undefined;
  standing: Standing;
  rerun: (files: readonly string[]) => boolean;
  say: (line: string) => void;
}

export type LongRunStart = { stopAtFirst: boolean } | { stillFailing: string };

export function layersOfStep(script: string): readonly Tier[] | undefined {
  if (script === 'test:unit') return ['unit'];
  return INTEGRATION_STEPS.some((step) => step.script === script) ? undefined : [];
}

const modeSaid = (what: string, asked: boolean, onRecord: boolean): string => {
  if (asked) return `${what} stops at the first file that fails, as ${STOP_AT_FIRST_FLAG} asks`;
  if (onRecord) return `${what} stops at the first file that fails, since it started with failures on record`;
  return `${what} runs each layer to its end and tells every failure as it happens; ${STOP_AT_FIRST_FLAG} ends it at the first`;
};

export function startLongRun({ what, asked, layers, standing, rerun, say }: LongRun): LongRunStart {
  const here = ({ file }: { file: string }): boolean => layers === undefined || layers.includes(layerOf(file));
  const owed = standing.owed.filter(here);
  const files = owed.map(({ file }) => file);
  if (owed.length > 0) {
    say(`━━ ${failedSaidOwed(owed, standing.branch)}; they run alone first, before anything long`);
    if (!rerun(files)) return { stillFailing: `what failed on the last run of ${standing.branch} still fails alone, so nothing long was started: fix it, and run it alone with ${aloneCommands(files).join(', then ')}` };
    say('━━ ✓ what failed last time passes alone, which is kept for this code');
  }
  const onRecord = standing.open.some(here);
  say(`━━ ${modeSaid(what, asked, onRecord)}`);
  return { stopAtFirst: asked || onRecord };
}

export interface ByHand extends Omit<LongRun, 'standing'> { standing: () => Standing }

export function startByHand(run: ByHand, env: NodeJS.ProcessEnv): void {
  if (startedByGate(env) || env[STOP_AT_FIRST] !== undefined) return;
  const start = startLongRun({ ...run, standing: run.standing() });
  if ('stillFailing' in start) throw new Error(start.stillFailing);
  env[STOP_AT_FIRST] = start.stopAtFirst ? '1' : '';
}

export const rerunAlone =(env: NodeJS.ProcessEnv) => (files: readonly string[]): boolean =>
  spawnSync(TSX, [import.meta.filename, ...files], { cwd: ROOT, env: { ...env, [FAILED_FIRST]: '1' }, stdio: 'inherit' }).status === 0;

export const startLongRunHere = (what: string, asked: boolean, layers: readonly Tier[] | undefined, env: NodeJS.ProcessEnv): LongRunStart =>
  startLongRun({ what, asked, layers, standing: standingIn(ROOT), rerun: rerunAlone(env), say: (line) => console.log(line) });

export const startByHandHere = (what: string, layers?: readonly Tier[]): void =>
  startByHand({ what, asked: process.argv.includes(STOP_AT_FIRST_FLAG), layers, standing: () => standingIn(ROOT), rerun: rerunAlone(process.env), say: (line) => console.log(line) }, process.env);

export function binariesThere(): boolean {
  const bin = join(ROOT, 'bin');
  if (existsSync(bin) && readdirSync(bin).length > 0) return true;
  return spawnSync('npm', ['run', 'setup:binaries', '--silent'], { cwd: ROOT, stdio: 'inherit' }).status === 0;
}

async function runAlone(files: readonly string[]): Promise<boolean> {
  if (!binariesThere()) return false;
  await holdTimedLock({ folder: timedLockFolder(process.env), worktree: ROOT, command: `what failed last time, alone: ${files.join(' ')}`, env: process.env, say: (line) => console.log(line) });
  const { runKeepingProofs } = await import('../coupling/rerun.js');
  const layers = [...new Set(files.map(layerOf))].sort((a, b) => layerPlace(a) - layerPlace(b));
  for (const layer of layers) if (!await runKeepingProofs(files.filter((file) => layerOf(file) === layer), new Set())) return false;
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    const start = startLongRunHere('the run', false, undefined, process.env);
    if ('stillFailing' in start) {
      console.error(start.stillFailing);
      process.exitCode = 1;
    }
  } else {
    runAlone(files).then((passed) => { process.exitCode = passed ? 0 : 1; }, (err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    });
  }
}
