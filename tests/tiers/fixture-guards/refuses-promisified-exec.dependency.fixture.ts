import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { it } from 'vitest';

it('starts a container itself through promisified exec', async () => {
  await promisify(exec)('docker run --rm busybox:1.37 true');
});
