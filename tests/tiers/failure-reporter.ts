import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import type { Reporter, TestModule } from 'vitest/node';
import { withFailure, type Failures } from '../lib/audits.js';

const ROOT = resolve(import.meta.dirname, '..', '..');

export function whyFailed(module: TestModule): string {
  const ofFile = module.errors().map((error) => error.message);
  const ofTests = [...module.children.allTests('failed')].flatMap((test) => (test.result().errors ?? []).map((error) => `${test.fullName}: ${error.message}`));
  return [...ofFile, ...ofTests].join('\n');
}

const firstLine = (message: string): string => message.split('\n')[0] ?? '';

export function namedFailures(module: TestModule): string[] {
  const file = relative(ROOT, module.moduleId);
  const ofFile = module.errors().map((error) => `${file}: ${firstLine(error.message)}`);
  const ofTests = [...module.children.allTests('failed')].flatMap((test) => (test.result().errors ?? []).map((error) => `${file} > ${test.fullName}: ${firstLine(error.message)}`));
  return [...ofFile, ...ofTests];
}

interface Unhandled { file: string | undefined; why: string }

export function unhandledOf(errors: ReadonlyArray<{ message?: string; VITEST_TEST_PATH?: string; VITEST_TEST_NAME?: string }>): Unhandled[] {
  return errors.map((error) => {
    const file = error.VITEST_TEST_PATH === undefined ? undefined : relative(ROOT, error.VITEST_TEST_PATH);
    const from = [file ?? 'a file vitest did not name', ...(error.VITEST_TEST_NAME === undefined ? [] : [error.VITEST_TEST_NAME])].join(' > ');
    return { file, why: `an error no test handled, from ${from}: ${firstLine(error.message ?? '')}` };
  });
}
export default class FailureReporter implements Reporter {
  onTestRunEnd(modules: ReadonlyArray<TestModule>, errors: ReadonlyArray<unknown> = []): void {
    const unhandled = unhandledOf(errors as Parameters<typeof unhandledOf>[0]);
    const names = process.env.KOALA_FAILED_NAMES;
    if (names) appendFileSync(names, [...modules.flatMap((module) => (module.state() === 'failed' ? namedFailures(module) : [])), ...unhandled.map((error) => error.why)].map((line) => `${line}\n`).join(''));
    const file = process.env.KOALA_GATE_FAILURES;
    if (!file) return;
    const failed = modules.filter((module) => module.state() === 'failed');
    if (failed.length === 0 && unhandled.length === 0) return;
    const at = new Date().toISOString();
    let failures: Failures = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Failures : {};
    for (const module of failed) failures = withFailure(failures, relative(ROOT, module.moduleId), { at, why: whyFailed(module) });
    for (const error of unhandled) failures = withFailure(failures, error.file ?? 'a run with no test to name', { at, why: error.why });
    writeFileSync(file, `${JSON.stringify(failures, null, 1)}\n`);
  }
}
