import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentLog } from './agent-log.js';
import { hostCluster } from './machine-cluster.js';

afterEach(() => { vi.restoreAllMocks(); });

describe('the machine agent\'s own log', () => {
  it('writes each line marked as the agent\'s, and is where the machine\'s cluster notes what its followers skipped', () => {
    const written = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    agentLog('connected to root at https://root.test');
    hostCluster(async () => undefined).log('the journal of k3s printed a line that is not a journal entry');
    expect(written.mock.calls).toEqual([
      ['[koala-local-agent] connected to root at https://root.test'],
      ['[koala-local-agent] the journal of k3s printed a line that is not a journal entry'],
    ]);
  });
});
