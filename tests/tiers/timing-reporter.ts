import { appendFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import type { Reporter, ReportedHookContext, TestCase, TestModule } from 'vitest/node';
import { keepTimings, OVER_BUDGET, overBudget, setupOverBudget, stoppedLine, tierOf } from '../lib/timings.js';

const ROOT = resolve(import.meta.dirname, '..', '..');

const lines = (lines: readonly string[]): string => lines.map((line) => `  ${line}`).join('\n');

const TEST_STOPPED = /^Test timed out in \d+ms/;
const HOOK_STOPPED = /^Hook timed out in \d+ms/;

export default class TimingReporter implements Reporter {
  private readonly openHooks = new Map<string, string[]>();

  onHookStart(hook: ReportedHookContext): void {
    this.openHooks.set(hook.entity.id, [...(this.openHooks.get(hook.entity.id) ?? []), hook.name]);
  }

  onHookEnd(hook: ReportedHookContext): void {
    const open = this.openHooks.get(hook.entity.id) ?? [];
    const at = open.lastIndexOf(hook.name);
    this.openHooks.set(hook.entity.id, at < 0 ? open : [...open.slice(0, at), ...open.slice(at + 1)]);
  }

  private hookOf(id: string, otherwise: string): string {
    return this.openHooks.get(id)?.[0] ?? otherwise;
  }

  onTestCaseResult(test: TestCase): void {
    const tier = tierOf(test.project.name);
    const name = `${relative(ROOT, test.module.moduleId)} > ${test.fullName}`;
    for (const error of test.result().errors ?? []) {
      if (TEST_STOPPED.test(error.message)) console.error(`\n${stoppedLine(name, tier)}`);
      else if (HOOK_STOPPED.test(error.message)) console.error(`\n${stoppedLine(name, tier, this.hookOf(test.id, 'beforeEach or afterEach'))}`);
    }
  }

  onTestModuleEnd(module: TestModule): void {
    const tier = tierOf(module.project.name);
    const file = relative(ROOT, module.moduleId);
    const entities = [{ id: module.id, name: file, errors: module.errors() }, ...[...module.children.allSuites()].map((suite) => ({ id: suite.id, name: `${file} > ${suite.fullName}`, errors: suite.errors() }))];
    for (const entity of entities) {
      const stopped = entity.errors.find((error) => HOOK_STOPPED.test(error.message));
      if (stopped) console.error(`\n${stoppedLine(entity.name, tier, this.hookOf(entity.id, 'beforeAll or afterAll'))}`);
      this.openHooks.delete(entity.id);
    }
  }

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
    keepTimings(timings, [
      ...modules.filter((module) => module.state() === 'passed').map((module) => ({ at, commit, kind: 'file' as const, name: relative(ROOT, module.moduleId), seconds: module.diagnostic().duration / 1000 })),
      ...tests.map((test) => ({ at, commit, kind: 'test' as const, name: test.name, seconds: test.seconds })),
    ]);
  }
}
