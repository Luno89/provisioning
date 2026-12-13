import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DISK_TESTS } from '@koala/environments';
import { TIMED_LOCKS } from './timed-lock.js';

const SHARE = 'exec 9>>"$1" || exit 1; flock -s 9 || exit $?; echo held; exec cat >/dev/null';

export const liveRunLock = (env: NodeJS.ProcessEnv): string => join(env[TIMED_LOCKS] ?? DISK_TESTS, 'live-run', 'live-run.lock');

export async function holdLiveRun(env: NodeJS.ProcessEnv): Promise<() => Promise<void>> {
  const lock = liveRunLock(env);
  mkdirSync(join(lock, '..'), { recursive: true });
  const child = spawn('sh', ['-c', SHARE, 'sh', lock], { stdio: ['pipe', 'pipe', 'pipe'] });
  let said = '';
  child.stderr.on('data', (chunk: Buffer) => { said += chunk.toString(); });
  const exited = new Promise<void>((done) => { child.once('exit', () => done()); });
  await new Promise<void>((done, failed) => {
    const lines = createInterface({ input: child.stdout });
    const ended = (code: number | null) => failed(new Error(`the live run's hold on main could not be taken in ${lock}: flock ended (${code})${said.trim() ? `: ${said.trim()}` : ''}`));
    child.once('error', failed);
    child.once('close', ended);
    lines.on('line', (line) => {
      if (line !== 'held') return;
      child.off('close', ended);
      lines.close();
      done();
    });
  });
  child.unref();
  (child.stdin as unknown as { unref(): void }).unref();
  (child.stdout as unknown as { unref(): void }).unref();
  (child.stderr as unknown as { unref(): void }).unref();
  return async () => {
    child.ref();
    child.stdin.end();
    await exited;
  };
}
