import { describe, expect, it } from 'vitest';
import type { Probing } from '@koala/engine-core/probed';
import { memoryReporter } from '../testing/memory-reporter.js';
import { stepFailureOf } from '../testing/step-failure.js';
import { removeSteps, runSteps, TAIL_LINES, wipeSteps, type Step, type StepState, type WipeScope } from './steps.js';

interface Host { installed: Set<string>; applied: string[]; probing: Probing }

const host = (...installed: string[]): Host => ({ installed: new Set(installed), applied: [], probing: { pace: { after: async () => undefined } } });

const install = (id: string, lines: string[] = []): Step<Host> => ({
  id,
  title: `Installing ${id}`,
  check: async (ctx) => (ctx.installed.has(id) ? { done: true } : { done: false, why: `${id} is not installed` }),
  apply: async (ctx, progress) => {
    for (const line of lines) progress.line(line);
    ctx.applied.push(id);
    ctx.installed.add(id);
  },
});

describe('runSteps', () => {
  it('applies each step that is not done, in order, and says each started and finished', async () => {
    const ctx = host();
    const reporter = memoryReporter();
    await runSteps([install('docker', ['pulling']), install('k3s')], ctx, reporter);
    expect(ctx.applied).toEqual(['docker', 'k3s']);
    expect(reporter.reported).toEqual([
      { kind: 'started', id: 'docker' },
      { kind: 'line', id: 'docker', text: 'pulling' },
      { kind: 'done', id: 'docker' },
      { kind: 'started', id: 'k3s' },
      { kind: 'done', id: 'k3s' },
    ]);
  });

  it('leaves a step that is already done alone and says so', async () => {
    const ctx = host('docker');
    const reporter = memoryReporter();
    await runSteps([install('docker'), install('k3s')], ctx, reporter);
    expect(ctx.applied).toEqual(['k3s']);
    expect(reporter.reported.slice(0, 2)).toEqual([{ kind: 'started', id: 'docker' }, { kind: 'already-done', id: 'docker' }]);
  });

  it('fails with the check\'s reason and what the step printed when applying did not make it done, and runs nothing after it', async () => {
    const ctx = host();
    const reporter = memoryReporter();
    const stubborn: Step<Host> = {
      id: 'firewall',
      title: 'Opening the firewall',
      check: async (): Promise<StepState> => ({ done: false, why: 'port 6443 is still closed' }),
      apply: async (_ctx, progress) => { progress.line('firewall-cmd: success'); },
    };
    const failure = await stepFailureOf(runSteps([stubborn, install('k3s')], ctx, reporter));
    expect(failure.stepId).toBe('firewall');
    expect(failure.title).toBe('Opening the firewall');
    expect(failure.why).toBe('port 6443 is still closed');
    expect(failure.tail).toEqual(['firewall-cmd: success']);
    expect(failure.message).toContain('Opening the firewall');
    expect(failure.message).toContain('port 6443 is still closed');
    expect(ctx.applied).toEqual([]);
    expect(reporter.reported.at(-1)).toEqual({ kind: 'failed', id: 'firewall', why: 'port 6443 is still closed', tail: ['firewall-cmd: success'] });
  });

  it('fails with the error\'s message and the tail when applying throws', async () => {
    const broken: Step<Host> = {
      id: 'k3s',
      title: 'Installing k3s',
      check: async () => ({ done: false, why: 'k3s is not installed' }),
      apply: async (_ctx, progress) => {
        progress.line('downloading');
        throw new Error('the checksum did not match');
      },
    };
    const failure = await stepFailureOf(runSteps([broken], host(), memoryReporter()));
    expect(failure.why).toBe('the checksum did not match');
    expect(failure.tail).toEqual(['downloading']);
    expect(failure.cause).toBeInstanceOf(Error);
  });

  it('fails with where it was when the check itself throws', async () => {
    const unreadable: Step<Host> = {
      id: 'docker',
      title: 'Installing Docker',
      check: async () => { throw new Error('permission denied reading /var/run/docker.sock'); },
      apply: async () => undefined,
    };
    const failure = await stepFailureOf(runSteps([unreadable], host(), memoryReporter()));
    expect(failure.stepId).toBe('docker');
    expect(failure.why).toContain('permission denied reading /var/run/docker.sock');
  });

  it('keeps only the last lines a step printed in its failure', async () => {
    const chatty: Step<Host> = {
      id: 'build',
      title: 'Building',
      check: async () => ({ done: false, why: 'not built' }),
      apply: async (_ctx, progress) => { for (let line = 1; line <= TAIL_LINES + 5; line += 1) progress.line(`line ${line}`); },
    };
    const failure = await stepFailureOf(runSteps([chatty], host(), memoryReporter()));
    expect(failure.tail).toHaveLength(TAIL_LINES);
    expect(failure.tail[0]).toBe('line 6');
    expect(failure.tail.at(-1)).toBe(`line ${TAIL_LINES + 5}`);
  });

  it('waits for the reporter before going on, so a reporter that sends progress elsewhere keeps its order', async () => {
    const order: string[] = [];
    const slow = { ...memoryReporter(), started: async () => { await new Promise((resolve) => setImmediate(resolve)); order.push('reported'); } };
    const step: Step<Host> = { ...install('docker'), check: async (ctx) => { order.push('checked'); return ctx.installed.has('docker') ? { done: true } : { done: false, why: 'no' }; } };
    await runSteps([step], host(), slow);
    expect(order[0]).toBe('reported');
  });
});

const removable = (id: string, removed: string[], lines: string[] = []): Step<Host> => ({
  ...install(id),
  remove: async (ctx, progress) => {
    for (const line of lines) progress.line(line);
    ctx.installed.delete(id);
    removed.push(id);
  },
});

describe('removeSteps', () => {
  it('removes what each step made, the last made first, saying each started and finished', async () => {
    const removed: string[] = [];
    const ctx = host('folder', 'mongo');
    const reporter = memoryReporter();
    await removeSteps([removable('folder', removed), install('room'), removable('mongo', removed, ['mongod stopped'])], ctx, reporter);
    expect(removed).toEqual(['mongo', 'folder']);
    expect(reporter.reported).toEqual([
      { kind: 'started', id: 'mongo' },
      { kind: 'line', id: 'mongo', text: 'mongod stopped' },
      { kind: 'done', id: 'mongo' },
      { kind: 'started', id: 'folder' },
      { kind: 'done', id: 'folder' },
    ]);
  });

  it('removes every step even when one fails, and then fails with where and why', async () => {
    const removed: string[] = [];
    const stuck: Step<Host> = { ...install('mongo'), remove: async (_ctx, progress) => { progress.line('mongod would not stop'); throw new Error('the port is still held'); } };
    const failure = await stepFailureOf(removeSteps([removable('folder', removed), stuck], host('folder', 'mongo'), memoryReporter()));
    expect(removed).toEqual(['folder']);
    expect(failure.stepId).toBe('mongo');
    expect(failure.why).toBe('removing it failed: the port is still held');
    expect(failure.tail).toEqual(['mongod would not stop']);
  });
});

const wipeable = (id: string, wiped: { id: string; scope: WipeScope }[], lines: string[] = []): Step<Host> => ({
  ...install(id),
  wipe: async (_ctx, progress, scope) => {
    for (const line of lines) progress.line(line);
    wiped.push({ id, scope });
  },
});

describe('wipeSteps', () => {
  it('wipes each step the last made first, each with the scope it was given, saying each started and finished', async () => {
    const wiped: { id: string; scope: WipeScope }[] = [];
    const reporter = memoryReporter();
    const scope: WipeScope = { mark: 'run-7' };
    await wipeSteps([wipeable('mongo', wiped), wipeable('temporal', wiped, ['namespace emptied']), wipeable('minio', wiped)], host(), reporter, scope);
    expect(wiped).toEqual([{ id: 'minio', scope }, { id: 'temporal', scope }, { id: 'mongo', scope }]);
    expect(reporter.reported).toEqual([
      { kind: 'started', id: 'minio' },
      { kind: 'done', id: 'minio' },
      { kind: 'started', id: 'temporal' },
      { kind: 'line', id: 'temporal', text: 'namespace emptied' },
      { kind: 'done', id: 'temporal' },
      { kind: 'started', id: 'mongo' },
      { kind: 'done', id: 'mongo' },
    ]);
  });

  it('hands a step everything it holds when no mark is given', async () => {
    const wiped: { id: string; scope: WipeScope }[] = [];
    await wipeSteps([wipeable('mongo', wiped)], host(), memoryReporter(), {});
    expect(wiped).toEqual([{ id: 'mongo', scope: {} }]);
  });

  it('says a step without a wipe has nothing to wipe', async () => {
    const wiped: { id: string; scope: WipeScope }[] = [];
    const reporter = memoryReporter();
    await wipeSteps([wipeable('mongo', wiped), install('folder')], host(), reporter, {});
    expect(wiped.map((entry) => entry.id)).toEqual(['mongo']);
    expect(reporter.reported.slice(0, 2)).toEqual([{ kind: 'started', id: 'folder' }, { kind: 'already-done', id: 'folder' }]);
  });

  it('waits after a wipe until its step says what it took is gone, saying why while it waits, and only then says it finished', async () => {
    const left = ['k0000aaaa-one is deleted, and Temporal\'s deleter has not finished with it', 'k0000aaaa-one is deleted, and Temporal\'s deleter has not finished with it', undefined];
    const looked: WipeScope[] = [];
    const step: Step<Host> = {
      ...wipeable('temporal', [], ['deleted k0000aaaa-one']),
      gone: async (_ctx, scope) => {
        looked.push(scope);
        const why = left.shift();
        return why === undefined ? { done: true } : { done: false, why };
      },
    };
    const reporter = memoryReporter();
    await wipeSteps([step], host('temporal'), reporter, { mark: 'k0000aaaa' });
    expect(looked).toEqual([{ mark: 'k0000aaaa' }, { mark: 'k0000aaaa' }, { mark: 'k0000aaaa' }]);
    expect(reporter.reported).toEqual([
      { kind: 'started', id: 'temporal' },
      { kind: 'line', id: 'temporal', text: 'deleted k0000aaaa-one' },
      { kind: 'line', id: 'temporal', text: 'waiting until what was wiped is gone: k0000aaaa-one is deleted, and Temporal\'s deleter has not finished with it' },
      { kind: 'done', id: 'temporal' },
    ]);
  });

  it('fails a wipe at once, saying why, when its step says what it waits for can never be gone', async () => {
    const step: Step<Host> = {
      ...wipeable('temporal', []),
      gone: async () => ({ done: false, why: 'default is deleted, and Temporal\'s deleter has not finished with it' }),
      ended: async () => 'the test Temporal ended: temporal was killed by SIGKILL',
    };
    const failure = await stepFailureOf(wipeSteps([step], host('temporal'), memoryReporter(), {}));
    expect(failure.stepId).toBe('temporal');
    expect(failure.why).toBe('wiping it failed: what was wiped from Installing temporal to be gone: the test Temporal ended: temporal was killed by SIGKILL (default is deleted, and Temporal\'s deleter has not finished with it)');
  });

  it('makes again what of its own a wipe took, as its step says, once what it took is gone, and not before', async () => {
    const order: string[] = [];
    let held = true;
    const step: Step<Host> = {
      ...wipeable('temporal', []),
      wipe: async () => { order.push('wiped'); },
      gone: async () => {
        order.push(held ? 'still held' : 'gone');
        const state: StepState = held ? { done: false, why: 'still held' } : { done: true };
        held = false;
        return state;
      },
      restore: async (_ctx, progress) => {
        order.push('restored');
        progress.line('registered default again');
      },
    };
    const reporter = memoryReporter();
    await wipeSteps([step], host('temporal'), reporter, {});
    expect(order).toEqual(['wiped', 'still held', 'gone', 'restored']);
    expect(reporter.reported.at(-2)).toEqual({ kind: 'line', id: 'temporal', text: 'registered default again' });
  });

  it('neither checks nor sets up a step it wipes, so a wipe from a process that did not start the step starts nothing', async () => {
    const asked: string[] = [];
    const step: Step<Host> = {
      ...wipeable('mongo', []),
      check: async () => { asked.push('check'); return { done: false, why: 'the test Mongo is not started' }; },
      apply: async () => { asked.push('apply'); },
      gone: async () => ({ done: true }),
    };
    await wipeSteps([step], host(), memoryReporter(), { mark: 'k0000aaaa' });
    expect(asked).toEqual([]);
  });

  it('fails a wipe whose step could not make again what of its own the wipe took, saying why', async () => {
    const step: Step<Host> = { ...wipeable('temporal', []), gone: async () => ({ done: true }), restore: async () => { throw new Error('Temporal\'s namespace default cannot be registered: 7 PERMISSION_DENIED'); } };
    const failure = await stepFailureOf(wipeSteps([step], host(), memoryReporter(), {}));
    expect(failure.why).toBe('wiping it failed: Temporal\'s namespace default cannot be registered: 7 PERMISSION_DENIED');
  });

  it('wipes every step even when one fails, and then fails with where and why', async () => {
    const wiped: { id: string; scope: WipeScope }[] = [];
    const stuck: Step<Host> = { ...install('minio'), wipe: async (_ctx, progress) => { progress.line('bucket in use'); throw new Error('the bucket would not empty'); } };
    const failure = await stepFailureOf(wipeSteps([wipeable('mongo', wiped), stuck], host(), memoryReporter(), {}));
    expect(wiped.map((entry) => entry.id)).toEqual(['mongo']);
    expect(failure.stepId).toBe('minio');
    expect(failure.why).toBe('wiping it failed: the bucket would not empty');
    expect(failure.tail).toEqual(['bucket in use']);
  });
});
