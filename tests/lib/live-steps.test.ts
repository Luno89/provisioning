import { describe, expect, it } from 'vitest';
import { failedRunEntries, ledgerEntriesOf, liveSteps, made, StepsFailed, type StepsIo, type StepsRecord } from './live-steps.js';

const io = () => {
  const said: string[] = [];
  const kept: StepsRecord[] = [];
  const sink: StepsIo = { log: (line) => { said.push(line); }, error: (line) => { said.push(line); }, keep: (record) => { kept.push(structuredClone(record)); }, logs: '/runs/release-live-1/run.log' };
  return { said, kept, sink };
};

describe('a live suite that goes on past a failure', () => {
  it('records an independent step that fails, runs every step after it, and ends naming it with the run\'s logs', async () => {
    const { said, kept, sink } = io();
    const ran: string[] = [];
    const steps = liveSteps('release-live', { io: sink });
    steps.dependent('install', 'root is installed', async () => { ran.push('install'); });
    steps.independent('policies', 'the network policies hold', async () => { ran.push('policies'); throw new Error('the store answered a pod of another namespace\nsecond line'); });
    steps.independent('temporal', 'Temporal answers only its own pods', async () => { ran.push('temporal'); });
    steps.dependent('upgrade', 'the instance upgrades', async () => { ran.push('upgrade'); });

    const ended = await steps.run().then(() => undefined, (err: unknown) => err);

    expect(ran).toEqual(['install', 'policies', 'temporal', 'upgrade']);
    expect(ended).toBeInstanceOf(StepsFailed);
    expect((ended as StepsFailed).record).toEqual({
      suite: 'release-live',
      failures: [{ id: 'policies', title: 'the network policies hold', kind: 'independent', lines: ['Error: the store answered a pod of another namespace', 'second line'], logs: '/runs/release-live-1/run.log' }],
      notRun: [],
    });
    expect(kept.at(-1)).toEqual((ended as StepsFailed).record);
    expect((ended as StepsFailed).message).toContain('1 step of release-live failed');
    expect((ended as StepsFailed).message).toContain('the network policies hold (policies, independent): Error: the store answered a pod of another namespace');
    expect(said).toContain('\n▶ Temporal answers only its own pods');
  });

  it('ends at a dependent step that fails, naming every later step it did not run and why', async () => {
    const { kept, sink } = io();
    const ran: string[] = [];
    const steps = liveSteps('mesh-live', { io: sink });
    steps.independent('signs-in', 'the owner signs in', async () => { ran.push('signs-in'); throw new Error('401'); });
    steps.dependent('joins', 'a second machine joins', async () => { ran.push('joins'); throw new Error('the join exited 1'); });
    steps.independent('agents', 'the machine shows its agents', async () => { ran.push('agents'); });
    steps.dependent('restart', 'the machine restarts', async () => { ran.push('restart'); });

    const ended = (await steps.run().then(() => undefined, (err: unknown) => err)) as StepsFailed;

    expect(ran).toEqual(['signs-in', 'joins']);
    expect(ended.record.failures.map(({ id, kind }) => [id, kind])).toEqual([['signs-in', 'independent'], ['joins', 'dependent']]);
    expect(ended.record.notRun).toEqual([
      { id: 'agents', title: 'the machine shows its agents', why: 'a second machine joins (joins) failed, and every step after it needs what it makes' },
      { id: 'restart', title: 'the machine restarts', why: 'a second machine joins (joins) failed, and every step after it needs what it makes' },
    ]);
    expect(ended.message).toContain('2 steps of mesh-live failed');
    expect(ended.message).toContain('not run: the machine shows its agents (agents)');
    expect(kept.at(-1)).toEqual(ended.record);
  });

  it('keeps each failure as it happens, so a run stopped later still says what failed before', async () => {
    const { kept, sink } = io();
    const steps = liveSteps('routing-live', { io: sink });
    steps.independent('mail', 'the instance emails its owner', async () => { throw new Error('no mail'); });
    let keptWhenNextRan: number | undefined;
    steps.independent('nested', 'nested addresses', async () => { keptWhenNextRan = kept.length; });

    await steps.run().catch(() => undefined);

    expect(keptWhenNextRan).toBe(1);
    expect(kept[0]!.failures.map(({ id }) => id)).toEqual(['mail']);
  });

  it('asks the suite what the world looked like after each failed step', async () => {
    const { sink } = io();
    const looked: string[] = [];
    const steps = liveSteps('release-live', { io: sink, whenFailed: async (err) => { looked.push((err as Error).message); } });
    steps.independent('a', 'a', async () => { throw new Error('first'); });
    steps.independent('b', 'b', async () => { throw new Error('second'); });

    await steps.run().catch(() => undefined);

    expect(looked).toEqual(['first', 'second']);
  });

  it('passes quietly when every step passes', async () => {
    const { kept, sink } = io();
    const steps = liveSteps('instance-live', { io: sink });
    steps.dependent('a', 'a', async () => undefined);
    steps.independent('b', 'b', async () => undefined);

    await expect(steps.run()).resolves.toBeUndefined();
    expect(kept).toEqual([]);
  });

  it('refuses two steps of one suite with the same id, which the ledger could not tell apart', () => {
    const steps = liveSteps('v1-live', { io: io().sink });
    steps.dependent('deploy', 'deploy', async () => undefined);
    expect(() => steps.independent('deploy', 'deploy again', async () => undefined)).toThrow('v1-live already has a step deploy');
  });
});

describe('a failed step whose error names an address', () => {
  it('keeps what the address carries to sign someone in out of its record and out of what it says', async () => {
    const { said, kept, sink } = io();
    const steps = liveSteps('v1-live', { io: sink });
    steps.independent('signs-out', 'logging out ends the session', async () => { throw new Error('the browser ended at http://root.test/oidc/session/end?id_token_hint=made-up-value-0123456789 and not on root'); });
    await steps.run().catch(() => undefined);
    expect(kept.at(-1)!.failures[0]!.lines[0]).toBe('Error: the browser ended at http://root.test/oidc/session/end?id_token_hint=<hidden> and not on root');
    expect(said.join('\n')).not.toContain('made-up-value');
  });
});

describe('what one step made for the steps after it', () => {
  it('hands it on, and says which never came when its step did not finish', () => {
    expect(made('books-1a2b3c', 'books\' namespace')).toBe('books-1a2b3c');
    expect(() => made(undefined, 'books\' namespace')).toThrow('books\' namespace was never made: the step that makes it did not finish');
  });
});

describe('what the ledger of failures takes from a suite', () => {
  it('gives each failed step a name of its own beside the suite\'s, with its title, first line and where its logs are', () => {
    const record: StepsRecord = {
      suite: 'release-live',
      failures: [{ id: 'policies', title: 'the network policies hold', kind: 'independent', lines: ['AssertionError: the store answered', 'more'], logs: '/runs/x/run.log' }],
      notRun: [],
    };
    expect(ledgerEntriesOf('release-live', record)).toEqual([
      { name: 'tests/release-live.ts#policies', why: 'the network policies hold: AssertionError: the store answered; its logs are in /runs/x/run.log' },
    ]);
  });

  it('keeps the suite\'s own name for every run that did not pass, and adds each failed step after it', () => {
    const record: StepsRecord = {
      suite: 'mesh-live',
      failures: [
        { id: 'signs-in', title: 'the owner signs in', kind: 'independent', lines: ['Error: 401'], logs: '/runs/m/run.log' },
        { id: 'joins', title: 'a second machine joins', kind: 'dependent', lines: ['Error: the join exited 1'], logs: '/runs/m/run.log' },
      ],
      notRun: [{ id: 'restart', title: 'the machine restarts', why: 'a second machine joins (joins) failed' }],
    };
    expect(failedRunEntries('mesh-live', '/runs/m', { outcome: 'failed', why: 'exited with code 1' }, record).map(({ name }) => name)).toEqual([
      'tests/mesh-live.ts', 'tests/mesh-live.ts#signs-in', 'tests/mesh-live.ts#joins',
    ]);
    expect(failedRunEntries('mesh-live', '/runs/m', { outcome: 'stopped', why: 'stopped by SIGTERM' }, undefined)).toEqual([
      { name: 'tests/mesh-live.ts', why: 'stopped: stopped by SIGTERM; kept in /runs/m' },
    ]);
  });

  it('says under the suite\'s own name the first cause its log named, never only how it exited', () => {
    const cause = ['✗ root moves onto the release (root-on-previous) failed', '[seed] failed: MongoServerError: An existing index has the same name'];
    expect(failedRunEntries('release-live', '/runs/r', { outcome: 'failed', why: 'exited with code 1' }, undefined, cause)).toEqual([
      { name: 'tests/release-live.ts', why: 'failed: ✗ root moves onto the release (root-on-previous) failed: [seed] failed: MongoServerError: An existing index has the same name; exited with code 1; kept in /runs/r' },
    ]);
  });
});
