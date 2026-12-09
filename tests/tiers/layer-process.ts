import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import { childScopeEnv, statOf, type TestRun } from '@koala/environments';
import { liveRuns } from '../lib/test-runs.js';
import { layerHangLimit, layerStoppedLine, type Tier } from '../lib/timings.js';
import { sweepUnderLimit, type Leftovers } from './sweep.js';

export type Ended = { code: number | null } | { stopped: string };

export interface LayerProcess {
  layer: Tier;
  budget: number;
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdio: StdioOptions;
  parent: TestRun;
  leftovers: Leftovers;
  spent?: number;
  ran?: readonly string[];
}

const running = new Set<ChildProcess>();
let endsWithThisProcess = false;

const stopGroup = (child: ChildProcess): void => {
  try {
    process.kill(-child.pid!, 'SIGKILL');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
};

function endWithThisProcess(): void {
  if (endsWithThisProcess) return;
  endsWithThisProcess = true;
  process.once('exit', () => { for (const child of running) stopGroup(child); });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => process.exit(1));
}

async function stillRunning(leader: number): Promise<string[]> {
  const files: string[] = [];
  for (const run of liveRuns()) {
    if ((await statOf(run.pid))?.group !== leader) continue;
    files.push(...Object.values(run.files).map((file) => `${file.file}: ${file.doing}`));
  }
  return files;
}

export function runLayerProcess(layer: LayerProcess): Promise<Ended> {
  endWithThisProcess();
  const left = layerHangLimit(layer.budget) * 1000 - (layer.spent ?? 0);
  return new Promise((done, failed) => {
    const child = spawn(layer.command, [...layer.args], { cwd: layer.cwd, env: { ...layer.env, ...childScopeEnv(layer.parent) }, stdio: layer.stdio, detached: true });
    running.add(child);
    let stopped: string | undefined;
    const limit = setTimeout(() => {
      void stillRunning(child.pid!).then((files) => {
        stopped = layerStoppedLine(layer.layer, layer.budget, files, layer.ran ?? []);
        stopGroup(child);
      }, (err: unknown) => {
        stopGroup(child);
        failed(err);
      });
    }, Math.max(left, 0));
    child.once('error', (err) => { clearTimeout(limit); running.delete(child); failed(err); });
    child.once('exit', (code) => {
      clearTimeout(limit);
      running.delete(child);
      const ended: Ended = stopped === undefined ? { code } : { stopped };
      sweepUnderLimit(layer.parent, layer.leftovers).then(() => done(ended), failed);
    });
  });
}
