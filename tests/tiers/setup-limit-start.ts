import type { TestProject } from 'vitest/node';
import { endSetupLimit, startSetupLimit } from './setup-limit.js';

export default function setup(project: TestProject): () => void {
  startSetupLimit(project.name);
  return () => endSetupLimit(project.name);
}
