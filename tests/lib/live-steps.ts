import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { EVIDENCE_VARIABLE, markFailing } from './failure-evidence.js';
import { urlsHidden } from './shown-url.js';

export type StepKind = 'independent' | 'dependent';

export interface StepFailure { id: string; title: string; kind: StepKind; lines: string[]; logs: string }
export interface StepNotRun { id: string; title: string; why: string }
export interface StepsRecord { suite: string; failures: StepFailure[]; notRun: StepNotRun[] }

export interface StepsIo {
  log: (line: string) => void;
  error: (line: string) => void;
  keep: (record: StepsRecord) => void;
  logs: string;
}

export const STEP_FAILURES_FILE = 'step-failures.json';
const FIRST_LINES = 8;

export class StepsFailed extends Error {
  constructor(readonly record: StepsRecord) {
    super(failedText(record));
    this.name = 'StepsFailed';
  }
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

export function failedText(record: StepsRecord): string {
  return [
    `${plural(record.failures.length, 'step')} of ${record.suite} failed:`,
    ...record.failures.map((failure) => `  ✗ ${failure.title} (${failure.id}, ${failure.kind}): ${failure.lines.join('\n      ')}\n      its logs are in ${failure.logs}`),
    ...record.notRun.map((step) => `  not run: ${step.title} (${step.id}), because ${step.why}`),
  ].join('\n');
}

const linesOf = (err: unknown): string[] => urlsHidden(err instanceof Error ? err.stack ?? `${err.name}: ${err.message}` : inspect(err)).split('\n').filter((line) => line.trim()).filter((line) => !/^\s+at /.test(line)).slice(0, FIRST_LINES);

export function stepsIo(env: NodeJS.ProcessEnv = process.env): StepsIo {
  const folder = env[EVIDENCE_VARIABLE];
  return {
    log: (line) => { console.log(line); },
    error: (line) => { console.error(line); },
    keep: (record) => {
      markFailing(env);
      if (!folder) return;
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, STEP_FAILURES_FILE), `${JSON.stringify(record, null, 1)}\n`);
    },
    logs: folder ? join(folder, 'run.log') : 'this run\'s own output, above: it was not started through tests/lib/run-live.ts, which keeps it',
  };
}

interface Step { id: string; title: string; kind: StepKind; body: () => Promise<unknown> }

export interface LiveSteps {
  independent: (id: string, title: string, body: () => Promise<unknown>) => void;
  dependent: (id: string, title: string, body: () => Promise<unknown>) => void;
  run: () => Promise<void>;
}

export function liveSteps(suite: string, options: { io?: StepsIo; whenFailed?: (err: unknown) => Promise<void> } = {}): LiveSteps {
  const io = options.io ?? stepsIo();
  const steps: Step[] = [];
  const add = (kind: StepKind) => (id: string, title: string, body: () => Promise<unknown>) => {
    if (steps.some((step) => step.id === id)) throw new Error(`${suite} already has a step ${id}, and the ledger of failures could not tell the two apart`);
    steps.push({ id, title, kind, body });
  };
  return {
    independent: add('independent'),
    dependent: add('dependent'),
    run: async () => {
      const record: StepsRecord = { suite, failures: [], notRun: [] };
      for (const [at, step] of steps.entries()) {
        io.log(`\n▶ ${step.title}`);
        try {
          await step.body();
        } catch (err) {
          const failure: StepFailure = { id: step.id, title: step.title, kind: step.kind, lines: linesOf(err), logs: io.logs };
          record.failures.push(failure);
          io.error(`✗ ${step.title} (${step.id}) failed${step.kind === 'independent' ? ', and the suite goes on: what it checks leaves the world as the steps after it need' : ''}:`);
          io.error(urlsHidden(inspect(err, { depth: 8 })));
          if (step.kind === 'dependent') {
            record.notRun = steps.slice(at + 1).map((later) => ({ id: later.id, title: later.title, why: `${step.title} (${step.id}) failed, and every step after it needs what it makes` }));
          }
          io.keep(record);
          if (options.whenFailed) await options.whenFailed(err);
          if (step.kind === 'dependent') break;
        }
      }
      if (record.failures.length === 0) return;
      io.error(`\n${failedText(record)}`);
      throw new StepsFailed(record);
    },
  };
}

export function made<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`${what} was never made: the step that makes it did not finish`);
  return value;
}

export function stepFailuresIn(folder: string): StepsRecord | undefined {
  const file = join(folder, STEP_FAILURES_FILE);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as StepsRecord : undefined;
}

export function ledgerEntriesOf(script: string, record: StepsRecord): { name: string; why: string }[] {
  return record.failures.map((failure) => ({ name: `tests/${script}.ts#${failure.id}`, why: `${failure.title}: ${failure.lines.slice(0, 1).join('')}; its logs are in ${failure.logs}` }));
}

export function failedRunEntries(script: string, folder: string, outcome: { outcome: string; why: string }, record: StepsRecord | undefined, cause?: readonly string[]): { name: string; why: string }[] {
  const first = cause && cause.length > 0 ? `${cause.join(': ')}; ` : '';
  return [{ name: `tests/${script}.ts`, why: `${outcome.outcome}: ${first}${outcome.why}; kept in ${folder}` }, ...(record ? ledgerEntriesOf(script, record) : [])];
}
