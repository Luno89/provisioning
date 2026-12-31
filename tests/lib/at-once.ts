import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aloneCommands } from './owed.js';
import { showGrowing } from './show-growing.js';
import { farPast, usuallySaid } from './timings.js';

export const SAID_AT_ONCE = 'KOALA_SAID_AT_ONCE';
export const CHANGED_FILES = 'KOALA_CHANGED_FILES';
export const FAILED_FIRST = 'KOALA_FAILED_FIRST';
export const STOP_AT_FIRST = 'KOALA_STOP_AT_FIRST';
export const STOP_AT_FIRST_FLAG = '--stop-at-first-failure';

export interface AtOnce { slow?: string; lines: string[] }

export const failedNow = (file: string, why: readonly string[]): string[] => [
  `✗ failed just now: ${file}`,
  ...why.map((one) => `    ${one.split('\n')[0]}`),
  `    run it alone: ${aloneCommands([file]).join('')}`,
];

export const muchSlower = (name: string, seconds: number, usual: { seconds: number; runs: number } | undefined): string | undefined =>
  (usual !== undefined && farPast('file', seconds, usual.seconds) ? `${name} took ${usuallySaid(seconds, usual)}` : undefined);

export const slowSaid = (slow: string): string => `‼ much slower than usual: ${slow}`;

export function sayAtOnce(said: AtOnce, env: NodeJS.ProcessEnv): void {
  console.error(`\n${said.lines.join('\n')}`);
  const file = env[SAID_AT_ONCE];
  if (file) appendFileSync(file, `${JSON.stringify(said)}\n`);
}

export const saySlow = (slow: string, env: NodeJS.ProcessEnv): void => sayAtOnce({ slow, lines: [slowSaid(slow)] }, env);

export const atOnceIn = (text: string): AtOnce[] => text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as AtOnce);

export function followAtOnce(file: string, say: (line: string) => void): { stop: () => void } {
  let rest = '';
  return showGrowing(file, (text) => {
    const whole = (rest + text).split('\n');
    rest = whole.pop() ?? '';
    for (const { lines } of atOnceIn(whole.join('\n'))) for (const line of lines) say(line);
  });
}

export const slowIn = (file: string): string[] =>
  (existsSync(file) ? atOnceIn(readFileSync(file, 'utf8')).flatMap(({ slow }) => (slow === undefined ? [] : [slow])) : []);

const AT_ONCE_END = '.at-once.jsonl';

export const saidBeside = (log: string): string => log.replace(/\.log$/, AT_ONCE_END);

export const slowUnder = (folder: string): string[] =>
  (existsSync(folder) ? readdirSync(folder) : []).filter((name) => name.endsWith(AT_ONCE_END)).sort().flatMap((name) => slowIn(join(folder, name)));
