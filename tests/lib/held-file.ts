import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

const WOULD_WAIT = 200;
const NOT_FOUND = 127;

const TAKE = `while :; do exec 9>>"$1" || exit 1; flock -n -E ${WOULD_WAIT} 9; got=$?; if [ "$got" -eq ${WOULD_WAIT} ]; then echo waiting; flock 9 || exit $?; elif [ "$got" -ne 0 ]; then exit "$got"; fi; [ "$1" -ef /proc/self/fd/9 ] && break; done; echo held; exec cat >/dev/null`;

export type FileHold = ChildProcessByStdio<Writable, Readable, Readable>;

const notTaken = (what: string, code: number | null, said: string): string =>
  `${what} could not be taken: ${code === NOT_FOUND ? 'flock is not installed (util-linux gives it)' : `flock ended (${code})${said.trim() ? `: ${said.trim()}` : ''}`}`;

export async function holdFile(file: string, what: string, waits: () => void | Promise<void>): Promise<FileHold> {
  const child = spawn('sh', ['-c', TAKE, 'sh', file], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout });
  let said = '';
  const hear = (chunk: Buffer): void => { said += chunk.toString(); };
  child.stderr.on('data', hear);
  await new Promise<void>((done, failed) => {
    const ended = (code: number | null) => failed(new Error(`${notTaken(what, code, said)}, in ${file}`));
    child.once('error', failed);
    child.once('close', ended);
    lines.on('line', (line) => {
      if (line === 'waiting') {
        void Promise.resolve().then(waits).catch(failed);
        return;
      }
      if (line !== 'held') return;
      child.off('close', ended);
      lines.close();
      child.stdout.destroy();
      child.stderr.off('data', hear);
      child.stderr.destroy();
      done();
    });
  }).catch((err: unknown) => {
    child.stdin.end();
    throw err;
  });
  return child;
}

export async function letGo(hold: FileHold): Promise<void> {
  if (hold.exitCode !== null || hold.signalCode !== null) return;
  const gone = new Promise<void>((done) => { hold.once('exit', () => { done(); }); });
  hold.stdin.end();
  await gone;
}
