import { stripVTControlCharacters } from 'node:util';
import { slowerFirst } from './timings.js';
import { FAILURES_FILE } from './audits.js';
import { urlsHidden } from './shown-url.js';
import { REPORTED } from './timings.js';
import { shortName, type GateStep, type StepBook, type StepFailed, type StepPassed } from './gates.js';

export type Lane = 'ship' | 'soak';

const LONGEST = 400;
const CLOCK = /^\d\d:\d\d:\d\d /;
const STEP_STARTS = /^▶ /;
const STEP_FAILED = /^(✗ .+ \([^()]+\) failed)(?:, and the suite goes on: .*)?:$/;
const NAMES_ERROR = /\b[A-Za-z]*Error: /;
const ENDED_ON = /^[A-Za-z]*Error: /;
const TRACE = /^\s+at /;

const cut = (line: string): string => (line.length > LONGEST ? `${line.slice(0, LONGEST - 1)}…` : line);

export function firstCauseIn(log: string): string[] | undefined {
  const lines = log.split('\n').map((line) => stripVTControlCharacters(line).replace(CLOCK, '').trimEnd());
  const at = lines.findIndex((line) => STEP_FAILED.test(line));
  if (at < 0) {
    const ended = lines.find((line) => ENDED_ON.test(line));
    return ended === undefined ? undefined : [cut(ended)];
  }
  const step = STEP_FAILED.exec(lines[at]!)![1]!;
  let from = at;
  while (from > 0 && !STEP_STARTS.test(lines[from - 1]!)) from -= 1;
  const said = lines.slice(from, at).find((line) => NAMES_ERROR.test(line) && !TRACE.test(line));
  const under = lines.slice(at + 1).find((line) => line.trim() !== '');
  const error = said ?? (under !== undefined && !STEP_STARTS.test(under) ? under : undefined);
  return error === undefined ? [cut(step)] : [cut(step), cut(error.trim())];
}

export interface SummaryRow { step: GateStep; result: 'passed' | 'failed' | 'not run' | 'carried'; minutes?: number; said?: string; cause?: string[]; more?: number; log?: string }

export interface RunEnding { commit?: string; ended?: string; stopped?: string }

const NOT_RUN = /^not run: /;
const CAUSE_LINES = 2;

function carriedSaid(kept: StepPassed, commit: string | undefined): string {
  const scope = kept.scope;
  if (scope?.ran === 'nothing') return `from ${scope.since.slice(0, 12)}, ${scope.passedAt ? `where it passed at ${scope.passedAt}` : 'where it passed'}: nothing it covers changed since`;
  return `passed on this commit${commit ? `, ${commit.slice(0, 12)},` : ''} at ${kept.at ?? 'a time it did not record'}`;
}

function failedRow(step: GateStep, failed: StepFailed): SummaryRow {
  const lines = failed.why.flatMap((said) => said.split('\n').filter((line) => line.trim() !== '').slice(0, 1));
  if (lines[0] !== undefined && NOT_RUN.test(lines[0])) return { step, result: 'not run', said: lines[0].replace(NOT_RUN, '') };
  const own = lines[0]?.startsWith('✗ ') ? CAUSE_LINES : 1;
  return {
    step,
    result: 'failed',
    cause: lines.slice(0, own).map(cut),
    ...(lines.length > own ? { more: lines.length - own } : {}),
    ...(failed.minutes === undefined ? {} : { minutes: failed.minutes }),
    ...(failed.log === undefined ? {} : { log: failed.log }),
  };
}

export function summaryRows(steps: readonly GateStep[], book: StepBook, ran: readonly string[], ending: RunEnding): SummaryRow[] {
  return steps.map((step): SummaryRow => {
    const failed = book.failed.find((one) => one.script === step.script);
    if (failed) return failedRow(step, failed);
    const kept = book.kept.find((one) => one.script === step.script);
    if (kept && ran.includes(step.script)) return { step, result: 'passed', minutes: kept.minutes };
    if (kept) return { step, result: 'carried', said: carriedSaid(kept, ending.commit) };
    if (ending.ended !== undefined) return { step, result: 'not run', said: `the run ended first: ${ending.ended}` };
    return { step, result: 'not run', said: ending.stopped ?? 'the run did not reach it' };
  });
}

const MARKS: Readonly<Record<SummaryRow['result'], string>> = { passed: '✓ passed  ', failed: '✗ failed  ', carried: '→ carried ', 'not run': '– not run ' };
const ORDER: readonly SummaryRow['result'][] = ['passed', 'carried', 'failed', 'not run'];

function rowSaid(row: SummaryRow): string[] {
  const short = shortName(row.step.script);
  const minutes = row.minutes === undefined ? '' : ` · ${row.minutes} min`;
  if (row.result === 'carried' || row.result === 'not run') return [`  ${MARKS[row.result]} ${short}: ${row.said}`];
  return [
    `  ${MARKS[row.result]} ${short}: ${row.step.name}${minutes}`,
    ...(row.cause ?? []).map((line) => `      ${line}`),
    ...(row.more ? [`      and ${row.more} more, each in ${FAILURES_FILE}`] : []),
    ...(row.log ? [`      its log: ${row.log}`] : []),
  ];
}

export function summarySaid(lane: Lane, commit: string, rows: readonly SummaryRow[], minutes: number, logs: readonly string[], slow: readonly string[] = []): string {
  const counts = ORDER.map((result) => [result, rows.filter((row) => row.result === result).length] as const).filter(([, count]) => count > 0);
  return [
    `━━ what this ${lane} of ${commit.slice(0, 12)} found, in ${minutes} min`,
    ...slowerFirst(slow, '  '),
    ...rows.flatMap(rowSaid),
    `  ${counts.map(([result, count]) => `${count} ${result}`).join(', ')}`,
    ...logs.map((line) => `  ${line}`),
  ].join('\n');
}

const LAST_SAID = 200;

export function failedSaid(why: readonly string[], said: string, log: string): string[] {
  const named = why.flatMap((one) => one.split('\n')).filter((line) => line.trim() !== '');
  if (named.length > 0) return [...named.map((line) => `  ${urlsHidden(line)}`), `  all it said: ${log}`];
  const lines = said.split('\n').map((line) => stripVTControlCharacters(line).trimEnd()).filter((line) => line.trim() !== '');
  const last = lines.slice(-LAST_SAID);
  return [
    ...(lines.length > last.length ? [`  the last ${last.length} of the ${lines.length} lines it said, having named no test that failed:`] : []),
    ...last.map((line) => `  ${urlsHidden(line)}`),
    `  all it said: ${log}`,
  ];
}

export const WORST_SHOWN = 3;

const OVER = `, ${REPORTED}`;
const TIMES = /(\d+(?:\.\d+)?) (s|min), (?:past (?:the|its)|usually) (\d+(?:\.\d+)?) (s|min)/;
const TOOK = /:? (?:its shared setup )?(?:took )?\d+(?:\.\d+)? (?:s|min), past (?:the|its) /;

const secondsOf = (count: string, unit: string): number => Number(count) * (unit === 'min' ? 60 : 1);

function timesOver(line: string): number {
  const found = TIMES.exec(line);
  return found ? secondsOf(found[1]!, found[2]!) / secondsOf(found[3]!, found[4]!) : 0;
}

const worstOf = (lines: readonly string[], shown: number): string[] =>
  lines.map((line, at) => ({ line, at, times: timesOver(line) })).sort((a, b) => b.times - a.times || a.at - b.at).slice(0, shown).map(({ line }) => line);

export function overBudgetIn(said: readonly string[]): string[] {
  const worst = new Map<string, string>();
  for (const line of said.flatMap((text) => text.split('\n')).map((one) => stripVTControlCharacters(one).trim()).filter((one) => one.endsWith(OVER))) {
    const name = line.slice(0, TOOK.exec(line)?.index ?? line.length);
    const known = worst.get(name);
    if (known === undefined || timesOver(line) > timesOver(known)) worst.set(name, line);
  }
  return [...worst.values()];
}

export function timingSaid(over: readonly string[], slower: readonly string[], kept: string, shown: number): string[] {
  if (over.length === 0 && slower.length === 0) return [];
  const counts = [...(over.length > 0 ? [`${over.length} ${REPORTED}`] : []), ...(slower.length > 0 ? [`${slower.length} slower than usual`] : [])];
  const worst = (what: string, lines: readonly string[]): string[] => (lines.length === 0 ? [] : [`  ${what}, the worst ${Math.min(shown, lines.length)}:`, ...worstOf(lines, shown).map((line) => `    ${line.replace(OVER, '')}`)]);
  return [`timing, a guide and not a gate: ${counts.join(', ')}; every line: ${kept}`, ...worst('over budget', over), ...worst('slower than usual', slower)];
}

export const timingKept = (over: readonly string[], slower: readonly string[]): string =>
  `${REPORTED}:\n${over.join('\n')}\n\nslower than usual:\n${slower.join('\n')}\n`;

export function roundFailed(result: { step: GateStep; minutes: number; log: string; notRun?: string; voided?: string }, said: string, at: string): StepFailed {
  const { name, script } = result.step;
  if (result.notRun !== undefined) return { name, script, at, why: [`not run: ${result.notRun}`] };
  if (result.voided !== undefined) return { name, script, at, why: [result.voided], minutes: result.minutes, log: result.log };
  return { name, script, at, why: firstCauseIn(said) ?? ['its log names no step that failed and no error it ended on'], minutes: result.minutes, log: result.log };
}

export const laneLost =(lane: Lane, failed: StepFailed): string =>
  `this run can no longer ${lane} since ${shortName(failed.script)}; it carries on to learn the rest`;

export interface BookedHooks { onPass: (ran: StepPassed) => void; onFail: (failed: StepFailed) => void }

export function summarising(lane: Lane, hooks: BookedHooks, say: (line: string) => void): BookedHooks & { ran: () => string[] } {
  const ran: string[] = [];
  let lost = false;
  return {
    onPass: (passed) => {
      ran.push(passed.script);
      hooks.onPass(passed);
    },
    onFail: (failed) => {
      ran.push(failed.script);
      hooks.onFail(failed);
      if (lost) return;
      lost = true;
      say(laneLost(lane, failed));
    },
    ran: () => [...ran],
  };
}

export async function withSummary<T>(body: () => Promise<T>, summary: (ended: string | undefined) => string, say: (text: string) => void): Promise<T> {
  let ended: string | undefined;
  try {
    return await body();
  } catch (err) {
    ended = err instanceof Error ? err.message : String(err);
    throw err;
  } finally {
    say(summary(ended));
  }
}
