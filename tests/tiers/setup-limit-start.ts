import type { TestProject } from 'vitest/node';
import { endSetupLimit, endTeardownLimit, startSetupLimit } from './setup-limit.js';

export default function setup(project: TestProject): () => void {
  startSetupLimit(project);
  return () => {
    endSetupLimit(project.name, false);
    endTeardownLimit(project.name);
  };
}
