import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { git } from '../lib/gate-records.js';
import { aloneCommands, changedSaid, failedSaidOwed } from '../lib/owed.js';
import { smallChecksOwed, type SmallChecks } from '../lib/standing.js';

const SETTINGS = String.raw`(?:(?:[A-Za-z_]\w*=\S*|nice(?:\s+-n\s*\S+|\s+-\d+)?|env|exec|nohup|time)\s+)*`;
const NPM = new RegExp(String.raw`^${SETTINGS}npm\s+((?:-\S+\s+|--prefix\s+\S+\s+)*)(?:(?:run|run-script)\s+(?:-\S+\s+)*(\S+)|(t|test))(.*)$`);
const TSX = new RegExp(String.raw`^${SETTINGS}(?:npx\s+)?(?:\S*\/)?tsx\s+\S*tests\/(?:ship|soak|coupling\/gather|lib\/run-live|[\w-]+-live)\.ts(.*)$`);
const LONG = /^(?:ship|soak|release:check|test|test:all|test:integration:coupled|test:.+-live)$/;
const GATHER_STEP = /(?:^|\s)(?:test:)?integration:coupled(?:\s|$)/;
const RUNS_NO_SUITE = /(?:^|\s)--(?:hotfix|commit)(?:\s|$)/;

export interface LongRunAt { command: string; dir: string }

const unquoted = (word: string): string => word.replace(/^(['"])(.*)\1$/, '$2');

const withoutQuoted = (command: string): string => command.replace(/'[^']*'|"[^"]*"/g, (quoted) => quoted.replace(/[;&|\n]/g, ' '));

function startsLong(part: string): boolean {
  const npm = NPM.exec(part);
  if (npm) {
    const script = npm[2] ?? 'test';
    const rest = npm[4] ?? '';
    return script === 'gate' ? GATHER_STEP.test(rest) : LONG.test(script) && !RUNS_NO_SUITE.test(rest);
  }
  const tsx = TSX.exec(part);
  return tsx !== null && !RUNS_NO_SUITE.test(tsx[1] ?? '');
}

export function longRunIn(command: string, cwd = process.cwd()): LongRunAt | undefined {
  let dir = cwd;
  for (const part of withoutQuoted(command).split(/&&|\|\||;|\||\n|\$\(|`|\(|\{\s/)) {
    const said = part.trim();
    const into = /^cd\s+(\S+)/.exec(said)?.[1];
    if (into) dir = resolve(dir, unquoted(into));
    if (!startsLong(said)) continue;
    const prefix = /\s--prefix\s+(\S+)/.exec(said)?.[1];
    return { command: said, dir: prefix ? resolve(dir, unquoted(prefix)) : dir };
  }
  return undefined;
}

export function refusal(command: string, root: string, owed: SmallChecks): string | undefined {
  if (owed.failed.length === 0 && owed.changed.length === 0) return undefined;
  return [
    `Small checks first: ${command} is a long run, and small checks that would show a failure in minutes are still owed on this code.`,
    ...(owed.failed.length > 0 ? [failedSaidOwed(owed.failed, owed.branch)] : []),
    ...(owed.changed.length > 0 && owed.since !== undefined ? [changedSaid(owed.changed, owed.since)] : []),
    'Run these, then start it again:',
    ...aloneCommands([...owed.failed.map(({ file }) => file), ...owed.changed], `${root}/`).map((line) => `  ${line}`),
  ].join('\n');
}

export function guardAnswer(input: { tool_input: { command?: string }; cwd: string }): object | undefined {
  const long = longRunIn(input.tool_input.command ?? '', input.cwd);
  if (!long) return undefined;
  const root = git(long.dir, ['rev-parse', '--show-toplevel']);
  const why = refusal(long.command, root, smallChecksOwed(root));
  return why === undefined ? undefined : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const answer = guardAnswer(JSON.parse(readFileSync(0, 'utf8')) as Parameters<typeof guardAnswer>[0]);
  if (answer) process.stdout.write(JSON.stringify(answer));
}
