import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { scratch } from '../testing/scratch.js';
import { RECORD } from './applied.js';
import { argumentAfter, processEnded, runFolderHolding, stopHeld } from './held.js';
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

describe('waiting for a process to end', () => {
  const what = 'mongod 4242, which held /run/mongo';

  it('asks waitpid to wait for that process to exit, and ends when it says it did', async () => {
    const processes = recordingProcesses(() => ({ code: 0 }));
    await processEnded(4242, what, processes);
    expect(processes.ran.map((run) => [run.command, ...run.args])).toEqual([['waitpid', '--exited', '4242']]);
  });

  it('fails, naming how waitpid ended and what it said, when it could not wait', async () => {
    const processes = recordingProcesses(() => ({ code: 1, stderr: 'waitpid: 4242: No such process\n' }));
    await expect(processEnded(4242, what, processes)).rejects.toThrow(`waitpid ended (1) waiting for the end of ${what}: waitpid: 4242: No such process`);
  });

  it('fails, naming the signal, when waitpid was killed', async () => {
    const processes = recordingProcesses(() => ({ signal: 'SIGKILL' }));
    await expect(processEnded(4242, what, processes)).rejects.toThrow(new RegExp(`^waitpid ended \\(SIGKILL\\) waiting for the end of ${what}$`));
  });

  it('fails, saying what gives waitpid, when it is not installed', async () => {
    await expect(processEnded(4242, what, recordingProcesses(() => undefined))).rejects.toThrow(`waitpid is not installed (util-linux gives it), so the end of ${what}, cannot be waited for`);
  });
});

describe('the test run whose folder holds a place', () => {
  it('is the one whose record is in the nearest folder above the place', async () => {
    const run = await folder();
    await writeFile(join(run, RECORD), JSON.stringify({ pid: 31, started: 'then' }));
    await mkdir(join(run, 'inner', 'mongo'), { recursive: true });
    await mkdir(join(run, 'inner', 'nested'));
    await writeFile(join(run, 'inner', 'nested', RECORD), JSON.stringify({ pid: 32, started: 'later' }));
    expect(await runFolderHolding(join(run, 'inner', 'mongo'))).toEqual({ pid: 31, started: 'then' });
    expect(await runFolderHolding(join(run, 'inner', 'nested', 'db'))).toEqual({ pid: 32, started: 'later' });
  });

  it('is a gone one, saying why, when its record was cut short and no process has the id its folder is named by', async () => {
    const run = join(await folder(), '2000000000');
    await mkdir(run);
    await writeFile(join(run, RECORD), '');
    expect(await runFolderHolding(join(run, 'mongo'))).toEqual({ pid: 2_000_000_000, gone: 'its record was cut short, as by a power cut' });
  });

  it('is refused when the record was cut short in a folder no run is named by, naming the folder and what to do', async () => {
    const run = await folder();
    await writeFile(join(run, RECORD), '{"pid":3');
    await expect(runFolderHolding(join(run, 'mongo'))).rejects.toThrow(`the test run record in ${run} was cut short, as by a power cut, and the folder is not named by a run's process, so whose it is cannot be told: remove ${run} if no test run is using it`);
  });

  it('is none when no folder above the place holds a run\'s record', async () => {
    expect(await runFolderHolding('/koala-held-in-no-run/mongo')).toBeUndefined();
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