import type { ParseArgsConfig } from 'node:util';
import type { CliIo } from '../signed-in.js';

export interface Answer {
  lines: string[];
  record?: unknown;
}

export type Options = NonNullable<ParseArgsConfig['options']>;

export interface Given {
  text(name: string): string | undefined;
  is(name: string): boolean;
  words: string[];
}

export interface Command {
  name: string;
  takes: string;
  about: string;
  options: Options;
  words: number;
  run(io: CliIo, given: Given): Promise<Answer>;
}

export const JSON_ANSWER: Options = { json: { type: 'boolean' } };
export const ON_A_KOALA: Options = { ...JSON_ANSWER, koala: { type: 'string' } };
export const TAKES_A_KOALA = '[--koala <address>] [--json]';
