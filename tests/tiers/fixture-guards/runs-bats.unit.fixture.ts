import { join } from 'node:path';
import { expect, it } from 'vitest';
import { repoBatsTools, runBats } from '../../lib/shell-units.js';

it('runs a bats file with the pinned bats', () => {
  const tools = repoBatsTools();
  if ('missing' in tools) expect.fail(tools.missing);
  const ran = runBats(tools, join(import.meta.dirname, 'passes.bats'), process.env);
  expect(ran.results.map((result) => result.ok)).toEqual([true]);
});
