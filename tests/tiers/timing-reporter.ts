import { appendFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import type { Reporter, TestModule } from 'vitest/node';
import { keepTimings, OVER_BUDGET, overBudget, setupOverBudget, tierOf } from '../lib/timings.js';
import { wasCut } from './whole-files.js';

const ROOT = resolve(import.meta.dirname, '..', '..');

const lines = (lines: readonly string[]): string => lines.map((line) => `  ${line}`).join('\n');

export default class TimingReporter implements Reporter {
  onTestRunEnd(modules: ReadonlyArray<TestModule>): void {
    const tests = modules.flatMap((module) => {
      const tier = tierOf(module.project.name);
      const file = relative(ROOT, module.moduleId);
      return [...module.children.allTests()].filter((test) => test.result().state === 'passed').map((test) => ({
        name: `${file} > ${test.fullName}`, tier, seconds: (test.diagnostic()?.duration ?? 0) / 1000,
      }));
    });
    const setups = modules.flatMap((module) => {
      const ms = module.meta().sharedSetupMs;
      return ms === undefined ? [] : [{ name: relative(ROOT, module.moduleId), tier: tierOf(module.project.name), seconds: ms / 1000 }];
    });
    const over = [...overBudget(tests), ...setupOverBudget(setups)];
    if (over.length > 0) console.log(`\nover budget, reported until each layer has a baseline:\n${lines(over)}`);
    const overFile = process.env[OVER_BUDGET];
    if (overFile && over.length > 0) appendFileSync(overFile, over.map((line) => `${line}\n`).join(''));
    const timings = process.env.KOALA_GATE_TIMINGS;
    const commit = process.env.KOALA_GATE_COMMIT;
    if (!timings || !commit) return;
    const at = new Date().toISOString();
    const passed = new Set(modules.filter((module) => module.state() === 'passed' && !wasCut(module)).map((module) => module.id));
    keepTimings(timings, [
      ...modules.filter((module) => passed.has(module.id)).map((module) => ({ at, commit, kind: 'file' as const, name: relative(ROOT, module.moduleId), seconds: module.diagnostic().duration / 1000 })),
      ...tests.map((test) => ({ at, commit, kind: 'test' as const, name: test.name, seconds: test.seconds })),
      ...modules.filter((module) => passed.has(module.id) && module.meta().sharedSetupMs !== undefined).map((module) => ({ at, commit, kind: 'hook' as const, name: `${relative(ROOT, module.moduleId)} > beforeAll`, seconds: (module.meta().sharedSetupMs ?? 0) / 1000 })),
    ]);
  }
}
