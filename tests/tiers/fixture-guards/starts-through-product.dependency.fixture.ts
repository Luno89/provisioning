import { join } from 'node:path';
import { expect, it } from 'vitest';
import { composeProvider } from '../../../packages/provision/src/compose.js';
import { localCommands } from '../../../packages/provision/src/local-commands.js';

it('starts a dependency through the product\'s own step', async () => {
  const commands = localCommands({ ...process.env, PATH: `${join(import.meta.dirname, 'bin')}:${process.env.PATH ?? ''}` });
  const provider = composeProvider('a dependency', { program: ['docker', 'compose'], files: ['compose.yml'] });
  await expect(provider.start({ commands }, { line: () => undefined })).resolves.toBeUndefined();
});
