import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import type { Reporter, TestModule } from 'vitest/node';
import { withFailure, type Failures } from '../lib/audits.js';

const ROOT = resolve(import.meta.dirname, '..', '..');
const FRAME = /^at (?:(.+?) \()?(?:file:\/\/)?(\/[^()]+?):(\d+):(\d+)\)?$/;
const UNDER = '    ';

interface Thrown { message?: string; stack?: string }

export function failedAt(stack: string | undefined): string[] {
  for (const line of (stack ?? '').split('\n')) {
    const frame = FRAME.exec(line.trim());
    if (!frame) continue;
    const file = relative(ROOT, frame[2]!);
    if (file.startsWith('..') || file.split('/').includes('node_modules') || !existsSync(frame[2]!)) continue;
    const at = `${file}:${frame[3]}:${frame[4]}`;
    const source = readFileSync(frame[2]!, 'utf8').split('\n')[Number(frame[3]) - 1]?.trim() ?? '';
    return [`at ${frame[1] ? `${frame[1]} (${at})` : at}`, `${frame[3]}| ${source}`];
  }
  return [];
}

export function told(error: Thrown): string {
  const [first = '', ...rest] = (error.message ?? '').trimEnd().split('\n');
  return [first, ...[...rest, ...failedAt(error.stack)].map((line) => `${UNDER}${line}`)].join('\n');
}

export function whyFailed(module: TestModule): string {
  const ofFile = module.errors().map((error) => told(error));
  const ofTests = [...module.children.allTests('failed')].flatMap((test) => (test.result().errors ?? []).map((error) => `${test.fullName}: ${told(error)}`));
  return [...ofFile, ...ofTests].join('\n');
}

export function namedFailures(module: TestModule): string[] {
  const file = relative(ROOT, module.moduleId);
  const ofFile = module.errors().map((error) => `${file}: ${told(error)}`);
  const ofTests = [...module.children.allTests('failed')].flatMap((test) => (test.result().errors ?? []).map((error) => `${file} > ${test.fullName}: ${told(error)}`));
  return [...ofFile, ...ofTests];
}

interface Unhandled { file: string | undefined; why: string }

export function unhandledOf(errors: ReadonlyArray<Thrown & { VITEST_TEST_PATH?: string; VITEST_TEST_NAME?: string }>): Unhandled[] {
  return errors.map((error) => {
    const file = error.VITEST_TEST_PATH === undefined ? undefined : relative(ROOT, error.VITEST_TEST_PATH);
    const from = [file ?? 'a file vitest did not name', ...(error.VITEST_TEST_NAME === undefined ? [] : [error.VITEST_TEST_NAME])].join(' > ');
    return { file, why: `an error no test handled, from ${from}: ${told(error)}` };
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
