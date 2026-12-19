import { describe, expect, it } from 'vitest';
import type { Reopening } from '@koala/engine-core/reopening';
import { historyGrpcError } from '../testing/grpc-errors.js';
import { closedAs, closedWith, endingOf } from './workflow-close.js';

const failedWorkflow = (message: string): Error => Object.assign(new Error('Workflow execution failed'), { name: 'WorkflowFailedError', cause: new Error(message) });
const serverDown = (): Error => Object.assign(new Error('4 DEADLINE_EXCEEDED: context deadline exceeded'), { name: 'ServiceError', cause: Object.assign(new Error('context deadline exceeded'), { code: 4 }) });

function answers(...said: Array<unknown>): { result: () => Promise<unknown>; asked: () => number } {
  let asked = 0;
  return {
    result: async () => {
      const next = said[Math.min(asked, said.length - 1)];
      asked += 1;
      if (next instanceof Error) throw next;
      return next;
    },
    asked: () => asked,
  };
}

const waitsNotAtAll = (): Reopening & { waited: number } => {
  const again = { waited: 0, seconds: 0, take: () => 0, atLeast: () => undefined, later: () => setTimeout(() => undefined, 0), reset: () => undefined, after: async () => { again.waited += 1; } };
  return again;
};

describe('how a workflow ended, as its caller waits for it', () => {
  it('is what it returned, or why it failed', async () => {
    expect(await endingOf(answers({ ok: true }))).toEqual({ ended: { ok: true } });
    expect(await endingOf(answers(failedWorkflow('the piece could not apply')))).toEqual({ failed: expect.stringContaining('the piece could not apply') as unknown });
  });

  it('waits through Temporal going away and coming back, as an upgrade restarts it, and reads the ending once it answers', async () => {
    const run = answers(serverDown(), serverDown(), { ok: true });
    const again = waitsNotAtAll();
    expect(await endingOf(run, again)).toEqual({ ended: { ok: true } });
    expect(run.asked()).toBe(3);
    expect(again.waited).toBe(2);
  });

  it('gives up on a refusal that will never pass', async () => {
    const refused = Object.assign(new Error('permission denied'), { code: 7 });
    await expect(endingOf(answers(refused), waitsNotAtAll())).rejects.toThrow('permission denied');
  });
});

describe('waiting for a workflow to close', () => {
  const closable = (...said: Array<unknown>) => {
    const base = answers(...said);
    return { ...base, describe: async () => ({ status: { name: 'COMPLETED' } }) as never };
  };

  it('re-opens at once when Temporal closes the connection or refuses a stream during GOAWAY, and reads how it closed', async () => {
    const run = closable(historyGrpcError('Connection dropped'), historyGrpcError('Stream refused by server'), undefined);
    expect(await closedWith(run)).toEqual({ as: 'COMPLETED' });
    expect(run.asked()).toBe(3);
    expect(await closedAs(closable(historyGrpcError('Connection dropped'), undefined))).toBe('COMPLETED');
  });

  it('stops instead of re-opening when its signal has already aborted', async () => {
    const stopping = new AbortController();
    const dropped = historyGrpcError('Connection dropped');
    let asked = 0;
    const run = {
      result: async () => {
        asked += 1;
        stopping.abort(new Error('stopping'));
        throw dropped;
      },
      describe: async () => ({ status: { name: 'COMPLETED' } }) as never,
    };
    await expect(closedWith(run, stopping.signal)).rejects.toBe(dropped);
    expect(asked).toBe(1);
  });

  it('still throws a real outage such as no connection established or DNS failure', async () => {
    const refused = historyGrpcError('No connection established. Last error: Error: connect ECONNREFUSED 127.0.0.1:7233');
    const dnsFailed = historyGrpcError('Name resolution failed for target dns:temporal:7233');
    await expect(closedWith(closable(refused))).rejects.toBe(refused);
    await expect(closedWith(closable(dnsFailed))).rejects.toBe(dnsFailed);
  });
});
