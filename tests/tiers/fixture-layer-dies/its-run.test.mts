import { appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { RUN_VARIABLE } from '@koala/environments';
import { expect, it } from 'vitest';

it('says its run and its folder, and never ends when told to hang', async () => {
  appendFileSync(process.env.FIXTURE_RUNS_IN!, `${JSON.stringify({ run: process.env[RUN_VARIABLE], folder: tmpdir() })}\n`);
  if (process.env.FIXTURE_HANGS) await new Promise(() => undefined);
  expect(process.env[RUN_VARIABLE]).toBeDefined();
});
