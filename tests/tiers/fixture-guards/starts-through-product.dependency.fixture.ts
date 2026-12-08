import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { composeStep } from '../../../packages/provision/src/compose.js';
import { localCommands } from '../../../packages/provision/src/local-commands.js';
import { runSteps, type Reporter } from '../../../packages/provision/src/steps.js';

it('starts a dependency when the product runs its step', async () => {
  const state = join(mkdtempSync(join(tmpdir(), 'fixture-guards-')), 'up');
  const commands = localCommands({ ...process.env, FIXTURE_STATE: state, PATH: `${join(import.meta.dirname, 'bin')}:${process.env.PATH ?? ''}` });
  const step = composeStep({ id: 'svc', title: 'a dependency', compose: { program: ['docker', 'compose'], files: ['compose.yml'] }, answers: async () => ({ done: true }) });
  const said: string[] = [];
  const reporter: Reporter = {
    started: (name) => void said.push(`started ${name.id}`),
    alreadyDone: (name) => void said.push(`alreadyDone ${name.id}`),
    line: () => undefined,
    done: (name) => void said.push(`done ${name.id}`),
    failed: (name, failure) => void said.push(`failed ${name.id}: ${failure.message}`),
  };
  await runSteps([step], { commands }, reporter);
  expect(said).toEqual(['started svc', 'done svc']);
});
