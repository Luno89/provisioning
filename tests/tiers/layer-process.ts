import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { childScopeEnv, processEnded, RUN_PARENT_VARIABLE, statNow, statOf, type TestRun } from '@koala/environments';
import type { PersonsLimit } from '../lib/stuck.js';
import { stuckSaid, watchStuck, type Ended as WatchEnded } from '../lib/stuck-watch.js';
import { liveRuns, RUNS_DIR, runsDir } from '../lib/test-runs.js';
import { keepTook, usualOfRun } from '../lib/timing-record.js';
import { muchSlower, saySlow } from '../lib/at-once.js';
import { layerFlatAtLeast, layerRunning, layerWhat, SLOWER, type Tier } from '../lib/timings.js';
import { judgedAs, watchLayerOutside, type OutsideJudged } from './layer-outside.js';
import { keepStopped } from './stuck-verdicts.js';
import { sweepUnderLimit, type Leftovers } from './sweep.js';

export type Ended = { code: number | null } | { stopped: string };

export interface LayerProcess {
  layer: Tier;
  workspace: string;
  limit?: PersonsLimit | undefined;
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdio: StdioOptions;
  parent: TestRun;
  leftovers: Leftovers;
  ran?: readonly string[];
  outside?: OutsideJudged;
  now?: () => number;
  limitClock?: (() => number) | undefined;
  programEnded?: ProgramEnded;
}

type ProgramEnded = (pid: number, what: string) => Promise<void>;

const running = new Set<ChildProcess>();
let endsWithThisProcess = false;

const killGroup = (leader: number): void => {
  try {
    process.kill(-leader, 'SIGKILL');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
};

const programsOf = (leader: number): number[] =>
  readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map(Number).filter((pid) => statNow(pid)?.group === leader);

async function stopGroup(leader: number, what: string, programEnded: ProgramEnded): Promise<void> {
  killGroup(leader);
  await Promise.all(programsOf(leader).map((pid) => programEnded(pid, `process ${pid} of ${what}`)));
}

function endWithThisProcess(): void {
  if (endsWithThisProcess) return;
  endsWithThisProcess = true;
  process.once('exit', () => { for (const child of running) killGroup(child.pid!); });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => process.exit(1));
}

async function stillRunning(leader: number, runs: string): Promise<string[]> {
  const files: string[] = [];
  for (const run of liveRuns(runs)) {
    if ((await statOf(run.pid))?.group !== leader) continue;
    files.push(...Object.values(run.files).map((file) => `${file.file}: ${file.doing}`));
  }
  return files;
}

export const layerRecordOf = (layer: Tier, workspace: string): string => `${layer} ${workspace}`;

export function runLayerProcess(layer: LayerProcess): Promise<Ended> {
  endWithThisProcess();
  const record = layerRecordOf(layer.layer, layer.workspace);
  const usual = usualOfRun(layer.env);
  const runs = layer.env[RUNS_DIR] ?? runsDir();
  const scope = childScopeEnv(layer.parent);
  return new Promise((done, failed) => {
    const child = spawn(layer.command, [...layer.args], { cwd: layer.cwd, env: { ...layer.env, [RUNS_DIR]: runs, ...scope }, stdio: layer.stdio, detached: true });
    running.add(child);
    const reachedOutside = watchLayerOutside({ layer: layer.layer, workspace: layer.workspace, runs, parent: scope[RUN_PARENT_VARIABLE], pid: () => child.pid }, layer.outside ?? judgedAs(layer.layer));
    const now = layer.now ?? (() => performance.now());
    const started = now();
    let stopped: string | undefined;
    let everyProgramEnded: Promise<void> = Promise.resolve();
    const stop = (ended: WatchEnded): void => {
      everyProgramEnded = stillRunning(child.pid!, runs).then((files) => {
        const told = { ...ended, line: `${ended.line}, ${layerRunning(files, layer.ran ?? [])}` };
        stopped = stuckSaid(told);
        keepStopped(layer.env, `layer: ${record}`, told);
      }).finally(() => stopGroup(child.pid!, layerWhat(layer.layer, layer.workspace), layer.programEnded ?? processEnded));
      everyProgramEnded.catch(failed);
    };
    const watch = watchStuck({
      watched: { what: () => layerWhat(layer.layer, layer.workspace), usual: () => usual('layer', record), flatAtLeast: layerFlatAtLeast(layer.layer), ...(layer.limit ? { limit: layer.limit } : {}) },
      roots: () => (child.pid === undefined ? [] : [child.pid]),
      say: (line) => { process.stderr.write(`\n${line}\n`); },
      runs,
      clock: layer.limitClock,
      ended: stop,
    });
    child.once('error', (err) => { watch.stop(); reachedOutside(); running.delete(child); failed(err); });
    child.once('exit', (exited) => {
      watch.stop();
      const code = reachedOutside() && exited === 0 ? 1 : exited;
      running.delete(child);
      const ended: Ended = stopped === undefined ? { code } : { stopped };
      const seconds = (now() - started) / 1000;
      const slow = seconds < SLOWER.atLeastSeconds ? undefined : muchSlower(layerWhat(layer.layer, layer.workspace), seconds, usual('layer', record));
      if (slow !== undefined) saySlow(slow, process.env);
      if (stopped === undefined && code === 0) keepTook(layer.env, 'layer', record, seconds);
      everyProgramEnded.then(() => sweepUnderLimit(layer.parent, layer.leftovers)).then(() => done(ended), failed);
    });
  });
}
