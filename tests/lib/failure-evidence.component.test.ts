import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('where kept failures live', () => {
  it('is ignored by git, so logs never reach a commit', () => {
    const root = fileURLToPath(new URL('../..', import.meta.url));
    expect(spawnSync('git', ['check-ignore', '-q', 'tests/.vm-logs/a/run.log'], { cwd: root }).status).toBe(0);
  });
});
