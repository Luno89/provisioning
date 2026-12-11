import type { TestProject } from 'vitest/node';
import { runSteps, terminalReporter } from '@koala/provision';
import { rootBase } from '../lib/root-steps.js';
import { namedSetup, namingSteps } from '@koala/environments/testing';

export default namedSetup('the root base image', async (project: TestProject): Promise<void> => {
  const base = await rootBase();
  await runSteps([base.step], undefined, namingSteps(terminalReporter({ write: (text: string) => process.stderr.write(text) })));
  project.provide('rootBase', base.path);
});
