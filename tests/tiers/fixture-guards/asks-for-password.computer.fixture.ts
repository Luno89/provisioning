import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('runs this computer\'s own sudo', () => {
  expect(spawnSync('sudo', ['--version']).status).toBe(0);
});
