import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import type { Reporter, TestModule } from 'vitest/node';
import { isSetupFailure } from '@koala/provision/testing/setup-failed';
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

export const setupKeyOf = (workspace: string, layer: string): string => `setup: ${[workspace, layer].filter(Boolean).join(' ')}`;

const setupKey = (module: TestModule): string => setupKeyOf(relative(ROOT, module.project.config.root), module.project.name);

export interface Blamed { own: string[]; setup: string[] }

export function blamed(module: TestModule): Blamed {
  const file = relative(ROOT, module.moduleId);
  const own: string[] = [];
  const setup: string[] = [];
  for (const error of module.errors()) {
    if (isSetupFailure(error)) setup.push(`${file}: ${told(error)}`);
    else own.push(told(error));
  }
  for (const test of module.children.allTests('failed')) {
    for (const error of test.result().errors ?? []) {
      if (isSetupFailure(error)) setup.push(`${file} > ${test.fullName}: ${told(error)}`);
      else own.push(`${test.fullName}: ${told(error)}`);
    }
  }
  return { own, setup };
}

export function namedFailures(module: TestModule): string[] {
  const file = relative(ROOT, module.moduleId);
  const ofFile = module.errors().map((error) => `${file}: ${told(error)}`);
  const ofTests = [...module.children.allTests('failed')].flatMap((test) => (test.result().errors ?? []).map((error) => `${file} > ${test.fullName}: ${told(error)}`));
  return [...ofFile, ...ofTests];
}

interface Unhandled { file: string | undefined; why: string; setup: boolean }

export function unhandledOf(errors: ReadonlyArray<Thrown & { VITEST_TEST_PATH?: string; VITEST_TEST_NAME?: string }>): Unhandled[] {
  return errors.map((error) => {
    const file = error.VITEST_TEST_PATH === undefined ? undefined : relative(ROOT, error.VITEST_TEST_PATH);
    const from = [file ?? 'a file vitest did not name', ...(error.VITEST_TEST_NAME === undefined ? [] : [error.VITEST_TEST_NAME])].join(' > ');
    return { file, why: `an error no test handled, from ${from}: ${told(error)}`, setup: isSetupFailure(error) };
  });
}

export function recorded(failures: Failures, at: string, modules: ReadonlyArray<TestModule>, unhandled: readonly Unhandled[]): Failures {
  const ofSetup = new Map<string, string[]>();
  const toSetup = (key: string, lines: readonly string[]): void => { if (lines.length > 0) ofSetup.set(key, [...(ofSetup.get(key) ?? []), ...lines]); };
  let kept = failures;
  for (const module of modules.filter((one) => one.state() === 'failed')) {
    const { own, setup } = blamed(module);
    if (own.length > 0) kept = withFailure(kept, relative(ROOT, module.moduleId), { at, why: own.join('\n') });
    toSetup(setupKey(module), setup);
  }
  for (const error of unhandled) {
    const module = error.setup ? modules.find((one) => relative(ROOT, one.moduleId) === error.file) : undefined;
    if (module) toSetup(setupKey(module), [error.why]);
    else kept = withFailure(kept, error.file ?? 'a run with no test to name', { at, why: error.why });
  }
  for (const [key, lines] of ofSetup) kept = withFailure(kept, key, { at, why: lines.join('\n') });
  return kept;
}

export default class FailureReporter implements Reporter {
  onTestRunEnd(modules: ReadonlyArray<TestModule>, errors: ReadonlyArray<unknown> = []): void {
    const unhandled = unhandledOf(errors as Parameters<typeof unhandledOf>[0]);
    const names = process.env.KOALA_FAILED_NAMES;
    if (names) appendFileSync(names, [...modules.flatMap((module) => (module.state() === 'failed' ? namedFailures(module) : [])), ...unhandled.map((error) => error.why)].map((line) => `${line}\n`).join(''));
    const file = process.env.KOALA_GATE_FAILURES;
    if (!file) return;
    if (!modules.some((module) => module.state() === 'failed') && unhandled.length === 0) return;
    const failures: Failures = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Failures : {};
    writeFileSync(file, `${JSON.stringify(recorded(failures, new Date().toISOString(), modules, unhandled), null, 1)}\n`);
  }
}
