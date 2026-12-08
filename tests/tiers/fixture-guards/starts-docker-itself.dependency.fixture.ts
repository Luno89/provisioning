import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('starts a container itself', () => {
  expect(spawnSync('docker', ['run', '--rm', 'busybox:1.37', 'true']).status).toBe(0);
});
