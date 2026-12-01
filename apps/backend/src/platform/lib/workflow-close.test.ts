import { describe, expect, it } from 'vitest';
import type { Reopening } from '@koala/engine-core/reopening';
import { endingOf } from './workflow-close.js';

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
  const again = { waited: 0, seconds: 0, take: () => 0, later: () => setTimeout(() => undefined, 0), reset: () => undefined, after: async () => { again.waited += 1; } };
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
