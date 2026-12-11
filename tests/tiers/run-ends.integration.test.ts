import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { innerRunEnv } from './inner-run.js';
import { READ_ONLY_MONGO } from './fixture-run-ends/read-only-mongo.js';

const BACKEND = resolve(import.meta.dirname, '../../apps/backend');
const CONFIG = join(import.meta.dirname, 'fixture-run-ends/vitest.config.ts');
const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

function vitestRun(tmp: string, env: Record<string, string> = {}): Promise<{ code: number | null; said: string }> {
  const child = spawn(process.execPath, [join(BACKEND, '../../node_modules/vitest/vitest.mjs'), 'run', '--config', CONFIG], { cwd: BACKEND, env: { ...process.env, ...innerRunEnv({ TMPDIR: tmp, ...env }) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  child.stdout.on('data', (chunk: Buffer) => { said += chunk.toString(); });
  child.stderr.on('data', (chunk: Buffer) => { said += chunk.toString(); });
  return new Promise((done) => child.once('close', (code) => done({ code, said })));
}

async function own(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'koala-run-ends-'));
  folders.push(folder);
  return folder;
}

describe('a test run whose Mongo is gone', () => {
  it('ends at once when the test Mongo cannot start, saying why and the room on its disk', async () => {
    const run = await vitestRun(await own(), { [READ_ONLY_MONGO]: 'yes' });
    expect(run.code).toBe(1);
    expect(run.said).toMatch(/the test Mongo could not start: .+\(disk where it writes: .+\/mongo, [0-9.]+ [KMGT]?B free\)/s);
  });

  it('is its own test run, whatever run it was started from', async () => {
    const tmp = await own();
    const run = await vitestRun(tmp, { [READ_ONLY_MONGO]: 'yes' });
    expect(run.said).toContain(`disk where it writes: ${tmp}/`);
  });

  it('ends with why when the test Mongo stops while a test waits on it', async () => {
    const run = await vitestRun(await own());
    expect(run.code).toBe(1);
    expect(run.said).toMatch(/the test Mongo ended while the run needed it: mongod exited with 0 .*\(disk where it writes: .+\/mongo, [0-9.]+ [KMGT]?B free\)/s);
  });
});
