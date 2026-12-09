import type { TestProject } from 'vitest/node';
import { runSteps, terminalReporter } from '@koala/provision';
import { rootBase } from '../lib/root-steps.js';

export default async function setup(project: TestProject): Promise<void> {
  const base = await rootBase();
  await runSteps([base.step], undefined, terminalReporter({ write: (text: string) => process.stderr.write(text) }));
  project.provide('rootBase', base.path);
}
