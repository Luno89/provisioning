import { spawn } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scratchFolder, writePrivate } from './files.js';
import { oneAtATime } from './one-at-a-time.js';

describe('work that only one process at a time may do', () => {
  let dir: string;
  let lock: string;
  beforeEach(() => { dir = scratchFolder('one-at-a-time'); lock = join(dir, 'work.lock'); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  const counted = () => {
    const seen = { inside: 0, most: 0, done: 0 };
    const work = async (): Promise<void> => {
      seen.inside += 1;
      seen.most = Math.max(seen.most, seen.inside);
      await new Promise((next) => { setImmediate(next); });
      seen.inside -= 1;
      seen.done += 1;
    };
    return { seen, work };
  };
  const doneTogether = async (many: number, rounds = 1): Promise<void> => {
    const { seen, work } = counted();
    for (let round = 0; round < rounds; round += 1) await Promise.all(Array.from({ length: many }, () => oneAtATime(lock, work)));
    expect(seen).toEqual({ inside: 0, most: 1, done: many * rounds });
    expect(readdirSync(dir)).toEqual([]);
  };

  it('is done by one after the other, every one of them, and leaves nothing behind', () => doneTogether(8));

  it('takes a holder that ends while others are still reaching it as ended, round after round', () => doneTogether(16, 60));

  it('hands back what the work made, and lets the next one in when the work fails', async () => {
    await expect(oneAtATime(lock, async () => { throw new Error('the work broke'); })).rejects.toThrow('the work broke');
    expect(await oneAtATime(lock, async () => 'made')).toBe('made');
  });

  it('is not held up by a process that ended while doing it, however many find that out at once, nor by another given its number since', async () => {
    await writePrivate(lock, JSON.stringify({ pid: process.pid, id: 'ended', at: join(dir, 'ended.sock') }));
    await writePrivate(`${lock}.clearing`, JSON.stringify({ pid: 2147483646, id: 'ended too', at: join(dir, 'ended-too.sock') }));
    await doneTogether(8);
  });

  it('says which process it waits for, and goes on the moment that one is killed', async () => {
    const here = join(import.meta.dirname, 'one-at-a-time.ts');
    const script = `import { oneAtATime } from ${JSON.stringify(here)}; await oneAtATime(${JSON.stringify(lock)}, () => new Promise(() => { console.log('doing it'); process.stdin.resume(); }));`;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { stdio: ['pipe', 'pipe', 'inherit'] });
    try {
      await new Promise((doing, ended) => {
        child.stdout.once('data', doing);
        child.once('exit', (code) => ended(new Error(`it ended first, with ${code}`)));
      });
      const waitedFor: number[] = [];
      const done = await oneAtATime(lock, async () => 'done here', (pid) => { waitedFor.push(pid); child.kill('SIGKILL'); });
      expect([done, waitedFor, existsSync(lock)]).toEqual(['done here', [child.pid], false]);
    } finally {
      child.kill('SIGKILL');
    }
  });
});
