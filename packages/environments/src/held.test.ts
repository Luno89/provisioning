import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scratch } from '../testing/scratch.js';
import { RECORD } from './applied.js';
import { argumentAfter, stopHeld } from './held.js';
import { alive, RUN_VARIABLE, statOf } from './run.js';

const { folder } = scratch('koala-held-', {});
const quiet = { line: () => undefined };

describe('the value a command line gives a flag', () => {
  it('is the argument after it', () => {
    expect(argumentAfter(['mongod', '--port', '27017', '--dbpath', '/d'], '--dbpath')).toBe('/d');
  });

  it('is none when the flag is not there, or is last', () => {
    expect(argumentAfter(['mongod', '--port', '27017'], '--dbpath')).toBeUndefined();
    expect(argumentAfter(['mongod', '--dbpath'], '--dbpath')).toBeUndefined();
  });
});

describe('stopping a process found holding a test run\'s place', () => {
  it('is refused for a process of a test run that is live, naming the run, and the process is left running', async () => {
    const run = await folder();
    await writeFile(join(run, RECORD), JSON.stringify({ pid: process.pid, started: (await statOf(process.pid))!.started }));
    await mkdir(join(run, 'mongo'));
    const env = { [RUN_VARIABLE]: '1:0:/another/checkout' };
    await expect(stopHeld({ name: 'mongod', pid: process.pid, place: join(run, 'mongo') }, quiet, env)).rejects.toThrow(new RegExp(`^mongod ${process.pid} holds ${join(run, 'mongo')} for test run \\d+, which is live, so it is not this run's to stop$`));
    expect(await alive(process.pid)).toBe(true);
  });
});
