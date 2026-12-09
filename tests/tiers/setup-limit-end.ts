import type { TestProject } from 'vitest/node';
import { endSetupLimit } from './setup-limit.js';

export default function setup(project: TestProject): void {
  endSetupLimit(project.name);
}
