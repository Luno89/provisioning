import { relative, resolve } from 'node:path';
import type { Reporter, TestModule } from 'vitest/node';
import { codeNow, keepPassed, PASSED_OFF, PASSED_ON, passedDir } from '../lib/passed-on.js';
import { passedWhole } from './whole-files.js';

const ROOT = resolve(import.meta.dirname, '..', '..');

export default class PassedReporter implements Reporter {
  private readonly asked = process.env[PASSED_ON];
  private code: string | undefined;

  onTestRunStart(): void {
    this.code = this.asked === PASSED_OFF ? undefined : codeNow(ROOT);
  }

  onTestRunEnd(modules: ReadonlyArray<TestModule>): void {
    if (this.code === undefined) return;
    const passed = passedWhole(modules).map((module) => relative(ROOT, module.moduleId));
    if (passed.length === 0 || codeNow(ROOT) !== this.code) return;
    keepPassed(this.asked ?? passedDir(ROOT), this.code, passed, new Date().toISOString());
  }
}
