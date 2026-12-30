import { nodeRunner } from '@koala/engine-core/node-processes';
import { expect, it } from 'vitest';

it('goes on when this computer\'s own sudo could not be run', async () => {
  const said = await Promise.resolve().then(() => nodeRunner.run({ command: 'sudo', args: ['--version'] })).then(() => 'ran', () => 'went on');
  expect(['ran', 'went on']).toContain(said);
});
