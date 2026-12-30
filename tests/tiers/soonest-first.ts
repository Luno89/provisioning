import { existsSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { BaseSequencer, type Reporter, type TestSpecification, type Vitest } from 'vitest/node';
import { CHANGED_FILES } from '../lib/at-once.js';
import type { Failures } from '../lib/audits.js';
import { ownTestsOf } from '../lib/owed.js';
import { changedSinceLongRun, failuresOf } from '../lib/standing.js';
import { timingRecord } from '../lib/timing-record.js';
import { eachTimingIn, tierOf, usualOf, type Timed } from '../lib/timings.js';
import { failedLately, inOrder } from './run-order.js';
import { GATE_FAILURES } from './stuck-verdicts.js';

const ROOT = resolve(import.meta.dirname, '..', '..');
const CODE = /\.(ts|tsx|mts|mjs|js|cjs)$/;

const changedNow = (): string[] => {
  const given = process.env[CHANGED_FILES];
  return given === undefined ? changedSinceLongRun(ROOT).files : given.split(',').filter(Boolean);
};

async function importersOf(files: readonly string[], changed: readonly string[]): Promise<string[]> {
  if (changed.length === 0) return [];
  const { importersAmong } = await import('../lib/imports.js');
  return importersAmong(ROOT, files, changed);
}

async function reached(files: readonly string[]): Promise<Set<string>> {
  const exists = (file: string): boolean => existsSync(resolve(ROOT, file));
  const changed = changedNow().filter(exists);
  return new Set([...changed, ...ownTestsOf(changed, exists), ...await importersOf(files.filter((file) => CODE.test(file)), changed.filter((file) => CODE.test(file)))]);
}

function failuresNow(): Failures {
  const kept = process.env[GATE_FAILURES];
  if (!kept) return failuresOf(ROOT);
  return existsSync(kept) ? JSON.parse(readFileSync(kept, 'utf8')) as Failures : {};
}

function timesOf(files: readonly string[]): Map<string, Timed[]> {
  const times = new Map<string, Timed[]>(files.map((file) => [file, []]));
  eachTimingIn(timingRecord(process.env), (row) => { if (row.kind === 'file') times.get(row.name)?.push(row); });
  return times;
}

export class SoonestFirst extends BaseSequencer {
  override async sort(specifications: TestSpecification[]): Promise<TestSpecification[]> {
    if (specifications.length < 2) return specifications;
    const files = specifications.map((one) => relative(ROOT, one.moduleId));
    const near = await reached(files);
    const failures = failuresNow();
    const times = timesOf(files);
    return inOrder(specifications.map((specification, at) => {
      const file = files[at]!;
      const passes = times.get(file) ?? [];
      const { config, name } = specification.project;
      return {
        specification,
        file,
        group: config.sequence.groupOrder,
        layer: tierOf(name),
        isolated: config.isolate,
        first: near.has(file) || failedLately(failures[file] ?? [], passes.map((row) => row.at)),
        usual: usualOf(passes, 'file', file)?.seconds,
      };
    })).map(({ specification }) => specification);
  }
}

export default class SoonestFirstReporter implements Reporter {
  onInit(vitest: Vitest): void {
    vitest.config.sequence.sequencer = SoonestFirst;
  }
}
