import { describe, expect, it } from 'vitest';
import { headroomReport, linkedWorktrees, sweepReport } from './worktree-sweep.js';

const GIB = 1024 ** 3;

describe('the linked worktrees git lists', () => {
  it('leaves out the main checkout and reads each one\'s head, branch, lock and whether its folder is gone', () => {
    const porcelain = [
      'worktree /code/main', 'HEAD aaa', 'branch refs/heads/main', '',
      'worktree /code/done', 'HEAD bbb', 'branch refs/heads/done', '',
      'worktree /code/held', 'HEAD ccc', 'branch refs/heads/held', 'locked kept by hand', '',
      'worktree /code/plain-lock', 'HEAD ddd', 'detached', 'locked', '',
      'worktree /code/gone', 'HEAD eee', 'branch refs/heads/gone', 'prunable gitdir file points to non-existent location', '',
    ].join('\n');

    expect(linkedWorktrees(porcelain)).toEqual([
      { path: '/code/done', head: 'bbb', branch: 'done' },
      { path: '/code/held', head: 'ccc', branch: 'held', locked: 'kept by hand' },
      { path: '/code/plain-lock', head: 'ddd', locked: '' },
      { path: '/code/gone', head: 'eee', branch: 'gone', prunable: true },
    ]);
  });
});

describe('what the sweep says', () => {
  it('names each removed worktree, each kept one with why, and a branch git would not delete', () => {
    expect(sweepReport({
      removed: [{ path: '/code/done', branch: 'done' }, { path: '/code/loose' }],
      kept: [{ path: '/code/fresh', why: 'its HEAD is not on main' }],
      branches: [{ name: 'done', deleted: false, why: 'error: the branch is not fully merged' }],
      pruned: ['/code/gone'],
      unreadable: ['1674 systemd', '2001 gpg-agent'],
    })).toEqual([
      'removed /code/done: merged into main and clean; branch done kept: error: the branch is not fully merged',
      'removed /code/loose: merged into main and clean',
      'pruned /code/gone: its folder was already gone',
      'kept /code/fresh: its HEAD is not on main',
      'not checked: the kernel would not show the working folder and open files of 1674 systemd, 2001 gpg-agent without sudo, so a worktree only they hold would not be seen as in use',
    ]);
  });

  it('says when there is no linked worktree', () => {
    expect(sweepReport({ removed: [], kept: [], branches: [], pruned: [], unreadable: [] })).toEqual(['no linked worktrees']);
  });
});

describe('the disk headroom', () => {
  it('says how much is free on each filesystem', () => {
    expect(headroomReport([{ mount: '/home', size: 674 * GIB, available: 133 * GIB }])).toEqual(['/home: 133.0 GiB free of 674.0 GiB (20%)']);
  });

  it('warns plainly under 15% free, naming kubelet\'s eviction on /', () => {
    expect(headroomReport([{ mount: '/', size: 94 * GIB, available: 7.6 * GIB }, { mount: '/home', size: 100 * GIB, available: 14 * GIB }])).toEqual([
      '/: 7.6 GiB free of 94.0 GiB (8%)',
      'WARNING: / is under 15% free. /var/lib/kubelet and Docker\'s images in /var/lib/containerd are on /, and kubelet evicts pods and taints the node with disk pressure when its filesystem falls under its eviction threshold (nodefs.available 10% by default). Free space before it does.',
      '/home: 14.0 GiB free of 100.0 GiB (14%)',
      'WARNING: /home is under 15% free.',
    ]);
  });
});
