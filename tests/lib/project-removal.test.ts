import { describe, expect, it } from 'vitest';
import { projectRemoved } from './project-removal.js';

describe('waiting for a deleted project to be gone', () => {
  it('waits while the removal still answers, and ends once it answers 404', async () => {
    const answers = [{ status: 200 }, { status: 200 }, { status: 404 }];
    let asked = 0;
    await projectRemoved('p1', async () => answers[Math.min(asked++, answers.length - 1)]!);
    expect(asked).toBe(3);
  });

  it('fails with the problem the removal reports, since that will not recover', async () => {
    await expect(projectRemoved('p1', async () => ({ status: 200, problem: 'the namespace is stuck terminating' })))
      .rejects.toThrow('deleting the project is stuck: the namespace is stuck terminating');
  });
});
