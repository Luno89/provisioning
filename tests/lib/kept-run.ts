import { spawn } from 'node:child_process';
import { createWriteStream, readFileSync } from 'node:fs';
import { forwardStops } from './run-live-signals.js';
import { lastLines } from './failure-evidence.js';

export interface KeptRunEnd { code: number | null; signal: NodeJS.Signals | null; stoppedBy: NodeJS.Signals | undefined; lastLines: string[] }

export interface KeptRun {
  command: string;
  args: readonly string[];
  log: string;
  env: NodeJS.ProcessEnv;
  wrapper: { on(event: string, listener: () => void): unknown };
  onStarted?: (() => void) | undefined;
}

export function runKept(run: KeptRun): Promise<KeptRunEnd> {
  const log = createWriteStream(run.log);
  const child = spawn(run.command, [...run.args], { stdio: ['inherit', 'pipe', 'pipe'], env: run.env });
  const stoppedBy = forwardStops(run.wrapper, child);
  child.stdout.on('data', (chunk: Buffer) => { process.stdout.write(chunk); log.write(chunk); });
  child.stderr.on('data', (chunk: Buffer) => { process.stderr.write(chunk); log.write(chunk); });
  run.onStarted?.();
  return new Promise((done, failed) => {
    child.on('error', failed);
    child.on('close', (code, signal) => {
      log.end(() => done({ code, signal, stoppedBy: stoppedBy(), lastLines: lastLines(readFileSync(run.log, 'utf8')) }));
    });
  });
}
