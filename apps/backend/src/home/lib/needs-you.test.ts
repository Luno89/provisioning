import { describe, expect, it } from 'vitest';
import { quietAttention as quiet } from '../testing/quiet.js';
import { movedFrom, needsYou, opensFor, type HomeRead } from './needs-you.js';

const read = (over: Partial<HomeRead> = {}): HomeRead => ({
  attention: { ok: true, value: quiet },
  approvals: { ok: true, value: [] },
  reviews: { ok: true, value: [] },
  releases: { ok: true, value: [] },
  designs: { ok: true, value: [] },
  named: { ok: true, value: [] },
  ...over,
});

const down = (dependency: string, since: string, over: object = {}) => ({ dependency, name: dependency, since, reason: 'no answer', process: 'backend', ...over }) as never;

describe('what needs the person, put together from every source', () => {
  it('is nothing, with nothing unread, when every source was read and holds nothing', () => {
    expect(needsYou(read())).toEqual({ lines: [], unread: [] });
  });

  it('has a line for each message that names the person, oldest first, after what waits for a yes and before what is broken, leading to its room', () => {
    const message = (messageId: string, at: string) => ({ conversationId: 'channel-p1', messageId, projectId: 'p1', project: 'Shop', room: 'general', title: '# general', by: 'bo@example.com', said: '@ann look', at });
    const { lines } = needsYou(read({
      named: { ok: true, value: [message('m2', '2026-12-28T10:02:00Z'), message('m1', '2026-12-28T10:01:00Z')] },
      releases: { ok: true, value: [{ id: 'r1', projectId: 'p1', project: 'Shop', commit: 'abc', since: 'then' }] },
      attention: { ok: true, value: { ...quiet, memoryKeepingDown: { since: 'then', reason: 'no model' } } },
    }));
    expect(lines.map((line) => line.id)).toEqual(['release:r1', 'named:channel-p1:m1', 'named:channel-p1:m2', 'memory-keeping']);
    expect(lines[1]).toEqual({ id: 'named:channel-p1:m1', kind: 'named', message: message('m1', '2026-12-28T10:01:00Z'), opens: { kind: 'room', projectId: 'p1', room: 'general' } });
  });

  it('has a line for each design that waits for a yes, oldest first, leading to the room it was shown in, or to its project once that room is gone', () => {
    const design = (designId: string, since: string, over: object = {}) => ({ designId, title: 'Portal', projectId: 'p1', project: 'Shop', room: 'general', roomTitle: '# general', since, ...over });
    const gone = design('d2', '2026-12-28T10:02:00Z', { room: undefined, roomTitle: 'a room since deleted' });
    const { lines } = needsYou(read({ designs: { ok: true, value: [gone, design('d1', '2026-12-28T10:01:00Z')] } }));
    expect(lines).toEqual([
      { id: 'design:d1', kind: 'design', design: design('d1', '2026-12-28T10:01:00Z'), opens: { kind: 'room', projectId: 'p1', room: 'general' } },
      { id: 'design:d2', kind: 'design', design: gone, opens: { kind: 'project', id: 'p1' } },
    ]);
  });

  it('has a line for each release that waits for a yes, the one that has waited longest first', () => {
    const release = (id: string, since: string) => ({ id, projectId: 'p1', project: 'Shop', commit: 'abc', since });
    const { lines } = needsYou(read({ releases: { ok: true, value: [release('r2', '2026-12-28T10:02:00Z'), release('r1', '2026-12-28T10:01:00Z'), release('r3', '2026-12-28T10:03:00Z')] } }));
    expect(lines.map((line) => line.id)).toEqual(['release:r1', 'release:r2', 'release:r3']);
  });

  it('has a line for each story that waits for a review, the one that has waited longest first', () => {
    const story = (leafId: string, claimedAt: string) => ({ leafId, title: leafId, branchId: 'b1', treeId: 't1', plan: 'Shop ERP', claimedAt });
    const { lines } = needsYou(read({ reviews: { ok: true, value: [story('l2', '2026-12-28T10:02:00Z'), story('l1', '2026-12-28T10:01:00Z'), story('l3', '2026-12-28T10:03:00Z')] } }));
    expect(lines.map((line) => line.id)).toEqual(['review:l1', 'review:l2', 'review:l3']);
  });

  it('puts what waits for a yes first, oldest first, then what is broken in the order the attention list had', () => {
    const lines = needsYou(read({
      approvals: { ok: true, value: [
        { id: 'a2', command: 'npm test', createdAt: '2026-12-28T10:02:00Z', leafId: 'leaf-2' },
        { id: 'a1', command: 'npm ci', createdAt: '2026-12-28T10:01:00Z', leafId: 'leaf-1', projectId: 'p1' },
      ] },
      reviews: { ok: true, value: [{ leafId: 'leaf-9', title: 'Invoice footer', branchId: 'b1', treeId: 't1', plan: 'Shop ERP', claimedAt: '2026-12-28T09:00:00Z' }] },
      releases: { ok: true, value: [{ id: 'r1', projectId: 'p1', project: 'Shop ERP', commit: 'abcdef1234', since: '2026-12-28T08:00:00Z' }] },
      attention: { ok: true, value: {
        ...quiet,
        waiting: [{ workflowId: 'run-1', kind: 'chat', title: 'Koala answering', since: '2026-12-28T10:00:00Z', opens: { kind: 'chat', id: 'c1' }, cancel: { via: 'run', runId: 'run-1' }, asking: ['shell'] }],
        failures: [{ id: 'f1', ownerId: 'o', workflowId: 'w1', kind: 'deploy', title: 'Deploying an app', opens: { kind: 'temporal', id: 'w1' }, reason: 'no room', failedAt: '2026-12-28T07:00:00Z' }],
        monitoring: {
          attention: [{ subject: { kind: 'app', id: 'd1', name: 'Books' }, state: 'down', reasons: ['not answering'] }],
          firing: [{ key: 'k1', name: 'down', summary: 'Books is down', about: { kind: 'app', deploymentId: 'd1' }, severity: 'critical', clusterId: 'c1' }],
        },
        memoryKeepingDown: { since: '2026-12-28T06:00:00Z', reason: 'no model' },
      } },
    })).lines;
    expect(lines.map((line) => `${line.kind}:${line.id}`)).toEqual([
      'approval:approval:a1',
      'approval:approval:a2',
      'waiting:waiting:run-1',
      'review:review:leaf-9',
      'release:release:r1',
      'memory-keeping:memory-keeping',
      'health:health:app:d1',
      'failure:failure:f1',
      'alert:alert:c1:k1',
    ]);
  });

  it('says where each line leads', () => {
    const lines = needsYou(read({
      reviews: { ok: true, value: [{ leafId: 'leaf-9', title: 'Invoice footer', branchId: 'b1', treeId: 't1', plan: 'Shop ERP', claimedAt: 'then' }] },
      releases: { ok: true, value: [{ id: 'r1', projectId: 'p1', project: 'Shop ERP', commit: 'abcdef1234', since: 'then' }] },
      attention: { ok: true, value: {
        ...quiet,
        dependencies: [down('mongo', '2026-12-28T05:00:00Z')],
        egressBehind: { since: 'then', reason: 'proxy away' },
        memoryKeepingDown: { since: 'then', reason: 'no model' },
        appLogouts: { waiting: [{ app: 'd1', name: 'Books', why: 'removed', since: 'then', attempts: 2, lastError: 'refused', lastTriedAt: 'then' } as never] },
        boundToWithdrawn: [{ projectId: 'p1', projectName: 'Shop', appId: 'd2', appName: 'Old', reason: 'gone' }],
        unreadClusters: [{ clusterId: 'c1', clusterName: 'study-pc', problem: 'offline' }],
        workloads: [{ clusterId: 'c1', clusterName: 'study-pc', namespace: 'shop', kind: 'Deployment', name: 'web', group: 'apps', about: { kind: 'other' }, pods: { total: 1, ready: 0 }, state: 'down', reasons: ['crash'], restarts: 4 }],
        monitoring: {
          attention: [{ subject: { kind: 'cluster', id: 'c1', name: 'study-pc' }, state: 'warning', reasons: ['disk'] }],
          firing: [{ key: 'k2', name: 'koala', summary: 'Koala is down', about: { kind: 'koala' }, severity: 'critical', clusterId: 'c1' }, { key: 'k3', name: 'disk', summary: 'Disk full', about: { kind: 'cluster' }, severity: 'warning', clusterId: 'c1' }],
        },
        signals: [{ id: 's1', kind: 'instruction', severity: 'high', state: 'open', at: 'then', runId: 'r', tool: 'fetch', said: 'a page told it what to do', conversationId: 'c9' } as never, { id: 's2', kind: 'instruction', severity: 'high', state: 'open', at: 'then', runId: 'r', tool: 'fetch', said: 'again' } as never],
      } },
    })).lines;
    expect(Object.fromEntries(lines.map((line) => [line.id, line.opens]))).toEqual({
      'review:leaf-9': { kind: 'story', treeId: 't1', branchId: 'b1', leafId: 'leaf-9' },
      'release:r1': { kind: 'project', id: 'p1', tab: 'releases' },
      'dependency:mongo': { kind: 'settings', section: 'koala' },
      egress: { kind: 'settings', section: 'koala' },
      'memory-keeping': { kind: 'agents' },
      'app-logout:d1:then:': { kind: 'app', id: 'd1', tab: 'people' },
      'withdrawn:p1:d2': { kind: 'project', id: 'p1' },
      'signal:s1': { kind: 'chat', id: 'c9' },
      'signal:s2': undefined,
      'cluster-unread:c1': { kind: 'machine', id: 'c1', tab: 'details' },
      'health:cluster:c1': { kind: 'machine', id: 'c1', tab: 'details' },
      'workload:c1/shop/Deployment/web': { kind: 'machine', id: 'c1', tab: 'details' },
      'alert:c1:k2': { kind: 'settings', section: 'koala' },
      'alert:c1:k3': { kind: 'machine', id: 'c1', tab: 'details' },
    });
  });

  it('opens work where it lives: a chat, a plan, a project, the checks on Agents, and everything that ran for the rest', () => {
    expect(opensFor({ kind: 'chat', id: 'c1' })).toEqual({ kind: 'chat', id: 'c1' });
    expect(opensFor({ kind: 'tree', id: 't1' })).toEqual({ kind: 'plan', id: 't1' });
    expect(opensFor({ kind: 'project', id: 'p1' })).toEqual({ kind: 'project', id: 'p1' });
    expect(opensFor({ kind: 'checks', id: 'x' })).toEqual({ kind: 'agents' });
    expect(opensFor({ kind: 'temporal', id: 'w1' })).toEqual({ kind: 'activity' });
    expect(opensFor({ kind: 'chat' })).toEqual({ kind: 'activity' });
  });

  it('makes one line of a dependency every process sees down, root first, then the one down longest, and a refusal a line of its own', () => {
    const lines = needsYou(read({ attention: { ok: true, value: {
      ...quiet,
      dependencies: [
        down('minio', '2026-12-28T03:00:00Z'),
        down('mongo', '2026-12-28T02:00:00Z', { process: 'worker-engine' }),
        down('mongo', '2026-12-28T01:00:00Z'),
        down('root', '2026-12-28T04:00:00Z'),
        down('root', '2026-12-28T04:30:00Z', { refused: true }),
      ],
    } } })).lines;
    expect(lines.map((line) => [line.id, line.kind === 'dependency' ? line.downs.length : 0])).toEqual([
      ['dependency:root', 1],
      ['dependency:mongo', 2],
      ['dependency:minio', 1],
      ['dependency:root:refused', 1],
    ]);
  });

  it('names each source it could not read, and still lists what the others hold', () => {
    const answer = needsYou(read({
      attention: { ok: false, why: 'the clusters did not answer' },
      reviews: { ok: false, why: 'mongo is away' },
      approvals: { ok: true, value: [{ id: 'a1', command: 'ls', createdAt: 'then', leafId: 'l' }] },
    }));
    expect(answer.lines.map((line) => line.id)).toEqual(['approval:a1']);
    expect(answer.unread).toEqual([
      { what: 'what is broken or failed', why: 'the clusters did not answer' },
      { what: 'the stories waiting for your review', why: 'mongo is away' },
    ]);
  });

  it('names what the attention read itself could not see: what runs, what the workers see, and whether apps took every logout', () => {
    expect(needsYou(read({ attention: { ok: true, value: {
      ...quiet,
      runningProblem: 'Temporal is not reachable',
      dependenciesUnread: 'mongo is away',
      appLogouts: { waiting: [], unread: 'root did not answer' },
    } } })).unread).toEqual([
      { what: 'what is running and waits on you', why: 'Temporal is not reachable' },
      { what: 'what the workers see of their dependencies', why: 'mongo is away' },
      { what: 'whether your apps took every logout', why: 'root did not answer' },
    ]);
  });
});

describe('whether what needs the person moved since they were last told', () => {
  it('is not moved the first time, when nothing was told yet', () => {
    expect(movedFrom(undefined, ['a'])).toBe(false);
  });

  it('is moved when a line came, went or was replaced, and not when the same lines come back', () => {
    expect(movedFrom(['a'], ['a', 'b'])).toBe(true);
    expect(movedFrom(['a', 'b'], ['a'])).toBe(true);
    expect(movedFrom(['a'], ['b'])).toBe(true);
    expect(movedFrom(['a', 'b'], ['a', 'b'])).toBe(false);
  });
});
