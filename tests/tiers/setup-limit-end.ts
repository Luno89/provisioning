import type { TestProject } from 'vitest/node';
import { endSetupLimit, startTeardownLimit } from './setup-limit.js';

export default function setup(project: TestProject): () => void {
  endSetupLimit(project.name, true);
  return () => startTeardownLimit(project);
}
