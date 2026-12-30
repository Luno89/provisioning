import { describe, expect, it } from 'vitest';
import { approvalsWaiting, releasesWaiting, storiesToReview } from './sources.js';

const leaf = (id: string, over: object = {}) => ({ id, ownerId: 'owner', branchId: 'b1', title: `Story ${id}`, status: 'claimed', claim: { evidence: 'ran it', at: '2026-12-28T09:00:00Z' }, review: { verdict: 'concern', at: '2026-12-28T09:05:00Z' }, createdAt: 'then', updatedAt: 'then', ...over }) as never;
const branches = [{ id: 'b1', ownerId: 'owner', treeId: 't1', title: 'Invoices', createdAt: 'then', updatedAt: 'then' }, { id: 'b2', ownerId: 'other', treeId: 't2', title: 'Theirs', createdAt: 'then', updatedAt: 'then' }];
const trees = [{ id: 't1', ownerId: 'owner', name: 'Shop ERP' }, { id: 't2', ownerId: 'other', name: 'Theirs' }] as never;

describe('the stories waiting for a person\'s review', () => {
  it('are their claimed stories a judge left for a person, each with its plan and where it sits', () => {
    expect(storiesToReview({ leaves: [leaf('l1')], branches, trees }, 'owner')).toEqual([
      { leafId: 'l1', title: 'Story l1', branchId: 'b1', treeId: 't1', plan: 'Shop ERP', claimedAt: '2026-12-28T09:00:00Z' },
    ]);
  });

  it('leave out a story still running, one already settled, one the judge has not read since it was claimed again, and anyone else\'s', () => {
    const leaves = [
      leaf('running', { status: 'running' }),
      leaf('settled', { status: 'succeeded' }),
      leaf('unjudged', { review: { verdict: 'concern', at: '2026-12-28T08:00:00Z' } }),
      leaf('never-judged', { review: undefined }),
      leaf('theirs', { ownerId: 'other', branchId: 'b2' }),
    ];
    expect(storiesToReview({ leaves, branches, trees }, 'owner')).toEqual([]);
  });

  it('leave out a story whose plan is gone, since no board shows it', () => {
    expect(storiesToReview({ leaves: [leaf('orphan', { branchId: 'gone' })], branches, trees }, 'owner')).toEqual([]);
  });
});

describe('the releases waiting for a person\'s yes', () => {
  const release = (id: string, over: object = {}) => ({ id, ownerId: 'owner', projectId: 'p1', pipelineRunId: 'run', commit: 'abcdef123456', image: 'i', state: 'preview', startedAt: 'then', updatedAt: '2026-12-28T10:00:00Z', ...over }) as never;

  it('are the ones in preview, named by their project', () => {
    expect(releasesWaiting([release('r1'), release('r2', { state: 'live' }), release('r3', { state: 'preparing' })], [{ id: 'p1', name: 'Shop ERP' }])).toEqual([
      { id: 'r1', projectId: 'p1', project: 'Shop ERP', commit: 'abcdef123456', since: '2026-12-28T10:00:00Z' },
    ]);
  });

  it('says so when the project of a waiting release is gone, and still lists it', () => {
    expect(releasesWaiting([release('r1', { projectId: 'gone' })], [])).toEqual([
      { id: 'r1', projectId: 'gone', project: 'a project that is gone', commit: 'abcdef123456', since: '2026-12-28T10:00:00Z' },
    ]);
  });
});

describe('the commands waiting for a person\'s yes', () => {
  it('are their own pending ones, oldest first, and nothing more of the record than the page shows', () => {
    const approvals = [
      { id: 'a2', ownerId: 'owner', leafId: 'l2', command: 'npm test', status: 'pending', createdAt: '2026-12-28T10:02:00Z', secret: 'kept' },
      { id: 'a1', ownerId: 'owner', leafId: 'l1', projectId: 'p1', command: 'npm ci', status: 'pending', createdAt: '2026-12-28T10:01:00Z' },
      { id: 'a3', ownerId: 'owner', leafId: 'l3', command: 'rm', status: 'approved', createdAt: 'then' },
      { id: 'a4', ownerId: 'other', leafId: 'l4', command: 'theirs', status: 'pending', createdAt: 'then' },
    ] as never;
    expect(approvalsWaiting(approvals, 'owner')).toEqual([
      { id: 'a1', leafId: 'l1', projectId: 'p1', command: 'npm ci', createdAt: '2026-12-28T10:01:00Z' },
      { id: 'a2', leafId: 'l2', command: 'npm test', createdAt: '2026-12-28T10:02:00Z' },
    ]);
  });
});
