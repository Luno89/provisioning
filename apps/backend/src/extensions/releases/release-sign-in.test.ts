import { describe, expect, it, vi } from 'vitest';
import { releaseSignInOf } from './release-sign-in.js';

const release = { ownerId: 'bo', projectId: 'p1' };

describe('the sign-in a release step sets up', () => {
  it('asks the project\'s sign-in for what to write and run, and records on it what happened', async () => {
    const ready = { secret: { kind: 'Secret' }, checksum: 'c1', commands: [['koala-sign-in-setup']] };
    const forProject = vi.fn().mockResolvedValue(ready);
    const recordForProject = vi.fn().mockResolvedValue(undefined);
    const signIn = releaseSignInOf({ forProject, recordForProject });
    expect(await signIn.ready(release)).toBe(ready);
    expect(forProject).toHaveBeenCalledWith('bo', 'p1');
    await signIn.record(release, { status: 'applied' });
    expect(recordForProject).toHaveBeenCalledWith('bo', 'p1', { status: 'applied' });
  });

  it('refuses, saying why, on a worker that cannot sign anyone in', async () => {
    const signIn = releaseSignInOf({ off: 'root deploys no apps, so it signs no one in to one' });
    await expect(signIn.ready(release)).rejects.toThrow('this worker cannot sign anyone in to a project: root deploys no apps, so it signs no one in to one');
  });
});
