import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { it } from 'vitest';

it('starts a container itself through promisified execFile', async () => {
  await promisify(execFile)('docker', ['run', '--rm', 'busybox:1.37', 'true']);
});
