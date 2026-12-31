import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scratch } from '../testing/scratch.js';
import { ended } from '../testing/test-runs.js';
import { RECORD } from './applied.js';
import { stopHeld } from './held.js';
import { RUN_VARIABLE } from './run.js';

const { folder } = scratch('koala-held-', {});

describe('a process left holding the folder of a gone run whose record was cut short', () => {
  it('is stopped, saying whose it was and why that run is known to be gone', async () => {
    const run = join(await folder(), '2000000000');
    await mkdir(run);
    await writeFile(join(run, RECORD), '');
    const place = join(run, 'mongo');
    const { [RUN_VARIABLE]: _ours, ...outside } = process.env;
    const holder = spawn('sleep', ['infinity'], { env: outside, stdio: 'ignore' });
    try {
      const said: string[] = [];
      await stopHeld({ name: 'mongod', pid: holder.pid!, place }, { line: (text) => { said.push(text); } }, {});
      await ended(holder);
      expect(holder.signalCode).toBe('SIGTERM');
      expect(said).toEqual([`stopped mongod ${holder.pid}, which held ${place} for gone test run 2000000000 (its record was cut short, as by a power cut)`]);
    } finally {
      holder.kill('SIGKILL');
    }
  });
});
