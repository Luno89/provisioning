import { TestRunner } from 'vitest';
import { cutKept, RUN_PID, runsDir } from '../lib/test-runs.js';

const run = process.env[RUN_PID];
const dir = runsDir();

export default class CutRunner extends TestRunner {
  override onCollectStart(file: Parameters<TestRunner['onCollectStart']>[0]): void {
    super.onCollectStart(file);
    if (run !== undefined && cutKept(dir, run)) this.cancel('test-failure');
  }
}
