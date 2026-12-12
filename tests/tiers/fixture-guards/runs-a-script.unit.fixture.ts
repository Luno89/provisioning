import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('runs a script with bash', () => {
  expect(spawnSync('bash', [join(import.meta.dirname, 'passes.bats')]).status).toBe(0);
});
