import { spawn } from 'node:child_process';
import { createWriteStream, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { redacted } from '../../apps/backend/src/infrastructure/lib/server-orders.js';
import { forwardStops } from './run-live-signals.js';
import { lastLines } from './failure-evidence.js';
import { urlsHidden } from './shown-url.js';

const PTY_RUN = fileURLToPath(new URL('./pty-run.py', import.meta.url));

export interface KeptRunEnd { code: number | null; signal: NodeJS.Signals | null; stoppedBy: NodeJS.Signals | undefined; lastLines: string[] }

export interface KeptRun {
  command: string;
  args: readonly string[];
  log: string;
  env: NodeJS.ProcessEnv;
  wrapper: { on(event: string, listener: () => void): unknown };
  secrets?: readonly string[] | undefined;
  onLine?: ((line: string) => void) | undefined;
}

export function cleanedLines(): { push(chunk: string): string[]; end(): string[] } {
  let pending = '';
  return {
    push(chunk) {
      const parts = (pending + chunk).split(/\r\n|\r|\n/);
      pending = parts.pop() ?? '';
      return parts.map((line) => stripVTControlCharacters(line));
    },
    end() {
      const rest = pending;
      pending = '';
      return rest ? [stripVTControlCharacters(rest)] : [];
    },
  };
}

const sizeOf = (): string => `${process.stdout.columns || 120},${process.stdout.rows || 40}`;

export function runKept(run: KeptRun): Promise<KeptRunEnd> {
  const log = createWriteStream(run.log);
  const clean = cleanedLines();
  const keep = (lines: string[]): void => {
    for (const line of lines) {
      const said = urlsHidden(redacted(line, run.secrets ?? []));
      log.write(`${said}\n`);
      if (!terminal) process.stdout.write(`${said}\n`);
      run.onLine?.(said);
    }
  };
  const terminal = process.stdout.isTTY === true;
  const child = spawn('python3', ['-I', PTY_RUN, run.command, ...run.args], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...run.env, KOALA_PTY_SIZE: sizeOf() } });
  const stoppedBy = forwardStops(run.wrapper, child);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => { if (terminal) process.stdout.write(chunk); keep(clean.push(chunk)); });
  return new Promise((done, failed) => {
    child.on('error', failed);
    child.on('close', (code, signal) => {
      keep(clean.end());
      log.end(() => done({ code, signal, stoppedBy: stoppedBy(), lastLines: lastLines(readFileSync(run.log, 'utf8')) }));
    });
  });
}
