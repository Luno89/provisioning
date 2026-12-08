import { join } from 'node:path';
import { expect, it } from 'vitest';
import { localCommands } from '../../../packages/provision/src/local-commands.js';

it('starts a dependency through the product\'s own command runner', async () => {
  const commands = localCommands({ ...process.env, PATH: `${join(import.meta.dirname, 'bin')}:${process.env.PATH ?? ''}` });
  const ran = await commands.run({ command: 'minio', args: ['server', '/data'] }, { line: () => undefined });
  expect(ran.code).toBe(0);
});
