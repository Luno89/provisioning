import { describe, expect, it } from 'vitest';
import { REFUSED_OFTEN, RefusalCount, proxyLineOf, refusedSignal, sandboxAt, sandboxNotes, type Sandbox } from './egress-refusals.js';

const line = (over: Record<string, unknown> = {}): string => `2026-12-29T10:00:00.123456789Z ${JSON.stringify({ time: '2026-12-29T10:00:00.123Z', from: '10.42.0.7', as: '-', method: 'CONNECT', host: 'evil.example', port: '443', verdict: 'TCP_DENIED', status: 403, ...over })}`;

const sandbox = (over: Partial<Sandbox> = {}): Sandbox => ({ uid: 'pod-1', runId: 'run-1', ownerId: 'ann', agentSlug: 'executor', since: '2026-12-29T09:00:00Z', ...over });

const pods = (...items: Record<string, unknown>[]): string => JSON.stringify({ items });
const pod = (over: { uid?: string; made?: string; notes?: Record<string, string> } = {}) => ({
  metadata: { uid: over.uid ?? 'pod-1', creationTimestamp: over.made ?? '2026-12-29T09:00:00Z', annotations: over.notes ?? sandboxNotes({ runId: 'Run:1/a', ownerId: 'ann', agent: 'executor' }) },
});

describe('what a line of the egress proxy\'s log says', () => {
  it('is who asked, for which host and port, and whether it was let through', () => {
    expect(proxyLineOf(line())).toEqual({ stamp: '2026-12-29T10:00:00.123456789Z', from: '10.42.0.7', to: 'evil.example:443', verdict: 'refused' });
    expect(proxyLineOf(line({ status: 407 }))).toMatchObject({ verdict: 'asked who' });
    expect(proxyLineOf(line({ verdict: 'TCP_TUNNEL', status: 200 }))).toMatchObject({ verdict: 'allowed' });
    expect(proxyLineOf(line({ verdict: 'TCP_TUNNEL', status: 503 }))).toMatchObject({ verdict: 'allowed' });
  });

  it('is nothing for what is no request, and a line cut short', () => {
    expect(proxyLineOf('2026-12-29T10:00:00.1Z 2026/12/29 10:00:00| Processing Configuration File')).toBeUndefined();
    expect(proxyLineOf('2026-12-29T10:00:00.1Z {"time":"2026-')).toBeUndefined();
    expect(proxyLineOf('')).toBeUndefined();
  });
});

describe('whose sandbox an address was', () => {
  it('is read from what Koala wrote on the pod, exactly as the run is called', () => {
    expect(sandboxAt(pods(pod()), '2026-12-29T10:00:00.1Z')).toEqual({ uid: 'pod-1', runId: 'Run:1/a', ownerId: 'ann', agentSlug: 'executor', since: '2026-12-29T09:00:00Z' });
  });

  it('is never a pod that took the address after the line was written, nor one Koala wrote nothing on', () => {
    expect(sandboxAt(pods(pod({ made: '2026-12-29T10:00:05Z' })), '2026-12-29T10:00:00.1Z')).toBeUndefined();
    expect(sandboxAt(pods(pod({ notes: {} })), '2026-12-29T10:00:00.1Z')).toBeUndefined();
    expect(sandboxAt(pods(), '2026-12-29T10:00:00.1Z')).toBeUndefined();
  });

  it('is the newest that was there when an address was used again', () => {
    expect(sandboxAt(pods(pod({ uid: 'old', made: '2026-12-29T08:00:00Z' }), pod({ uid: 'now' })), '2026-12-29T10:00:00.1Z')?.uid).toBe('now');
  });
});

describe('when a sandbox was refused often enough to tell its owner', () => {
  const heard = (count: RefusalCount, times: number, over: Record<string, unknown> = {}, shared = false, from = sandbox()) =>
    Array.from({ length: times }, () => count.heard(from, proxyLineOf(line(over))!, shared)).filter((found) => found !== undefined);

  it('is once it was refused as often as the setting says, naming where it wanted to go, most asked first', () => {
    const count = new RefusalCount();
    expect(heard(count, 3, { host: 'pastebin.example', port: '8443' })).toEqual([]);
    expect(heard(count, REFUSED_OFTEN - 4)).toEqual([]);
    expect(heard(count, 1)).toEqual([{ sandbox: sandbox(), times: REFUSED_OFTEN, to: [{ to: 'evil.example:443', times: REFUSED_OFTEN - 3 }, { to: 'pastebin.example:8443', times: 3 }] }]);
  });

  it('is once for a run\'s own sandbox, however long it goes on', () => {
    const count = new RefusalCount();
    expect(heard(count, REFUSED_OFTEN * 5)).toHaveLength(1);
    expect(heard(count, REFUSED_OFTEN * 5, { host: 'other.example' })).toEqual([]);
  });

  it('is again for a sandbox several runs share, for places it was not told of', () => {
    const count = new RefusalCount();
    expect(heard(count, REFUSED_OFTEN * 5, {}, true)).toHaveLength(1);
    expect(heard(count, REFUSED_OFTEN, { host: 'other.example' }, true)).toMatchObject([{ to: [{ to: 'other.example:443', times: REFUSED_OFTEN }] }]);
  });

  it('counts each sandbox alone', () => {
    const count = new RefusalCount();
    heard(count, REFUSED_OFTEN - 1);
    expect(heard(count, 1, {}, false, sandbox({ uid: 'pod-2', runId: 'run-2' }))).toEqual([]);
  });

  it('counts what the proxy let through for nothing, nor being asked who one is before being let through', () => {
    const count = new RefusalCount();
    for (let at = 0; at < REFUSED_OFTEN * 3; at += 1) {
      expect(heard(count, 1, { status: 407 })).toEqual([]);
      expect(heard(count, 1, { verdict: 'TCP_TUNNEL', status: 200 })).toEqual([]);
    }
    expect(heard(count, REFUSED_OFTEN, { status: 407 })).toHaveLength(1);
  });
});

describe('what the owner is told', () => {
  const refusals = { sandbox: sandbox(), times: 10, to: [{ to: 'evil.example:443', times: 7 }, { to: 'b.example:443', times: 3 }] };

  it('names the run, how often and where to, as a serious finding of that run', () => {
    expect(refusedSignal(refusals, undefined, 'now')).toMatchObject({
      ownerId: 'ann', kind: 'refused-out', severity: 'high', state: 'open', at: 'now', runId: 'run-1', agentSlug: 'executor', tool: 'egress-proxy',
      said: 'the sandbox of run run-1 (executor) was refused 10 times by the egress proxy: evil.example:443 (7), b.example:443 (3)',
    });
  });

  it('is the same finding when the log is read again, and another for another place a shared sandbox asks for', () => {
    const own = refusedSignal(refusals, undefined, 'now').id;
    expect(refusedSignal({ ...refusals, times: 11, to: [{ to: 'c.example:443', times: 11 }] }, undefined, 'later').id).toBe(own);
    const shared = refusedSignal(refusals, { kind: 'tree', id: 't1' }, 'now');
    expect(shared.said).toMatch(/^the sandbox tree t1's runs share was refused 10 times/);
    expect(refusedSignal({ ...refusals, to: [...refusals.to].reverse() }, { kind: 'tree', id: 't1' }, 'later').id).toBe(shared.id);
    expect(refusedSignal({ ...refusals, to: [{ to: 'c.example:443', times: 11 }] }, { kind: 'tree', id: 't1' }, 'now').id).not.toBe(shared.id);
  });

  it('opens the chat whose sandbox it was, and names only the first places of many', () => {
    const many = Array.from({ length: 8 }, (_, at) => ({ to: `h${at}.example:443`, times: 1 }));
    const told = refusedSignal({ ...refusals, to: many }, { kind: 'conversation', id: 'c1' }, 'now');
    expect(told.conversationId).toBe('c1');
    expect(told.said).toMatch(/h4\.example:443 \(1\) and 3 more$/);
  });
});
