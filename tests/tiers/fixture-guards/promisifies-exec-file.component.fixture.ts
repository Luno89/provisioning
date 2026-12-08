import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

it('answers stdout and stderr when execFile is promisified under the guard', async () => {
  const ran = await promisify(execFile)('git', ['--version']);
  expect(ran.stdout).toContain('git version');
  expect(typeof ran.stderr).toBe('string');
});
