#!/usr/bin/env tsx

import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createDatabase, databaseSettingsFrom, namesUnderstood, nodeProcesses, succeeded, whyNotBack, type Database, type DatabaseSettings, type OneWayChange } from '../platform/index.js';
import type { Processes } from '@koala/engine-core/processes';
import { ACCOUNTS_WITHOUT_EMAIL, accountsLeftWithoutEmail } from '../accounts/index.js';
import { failedStep } from './failed-step.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

export const ONE_WAY_CHANGES_FILE = 'apps/backend/src/platform/one-way-changes.json';
export const CANNOT_GO_BACK = 3;

export type RootsData = Pick<Database, 'accounts' | 'close'>;

export const oneWayChanges = (db: Pick<Database, 'accounts'>): OneWayChange[] => [
  { name: ACCOUNTS_WITHOUT_EMAIL, made: async () => accountsLeftWithoutEmail(await db.accounts.getUsers()) },
];

async function understoodAt(repo: string, ref: string, processes: Processes): Promise<string[]> {
  const git = (args: string[]) => succeeded(processes, { command: 'git', args, cwd: repo });
  const carried = await git(['ls-tree', '--name-only', ref, '--', ONE_WAY_CHANGES_FILE]);
  return namesUnderstood(carried.trim() ? await git(['show', `${ref}:${ONE_WAY_CHANGES_FILE}`]) : undefined);
}

export async function whyNotBackTo(ref: string, repo: string, open: () => Promise<RootsData>, processes: Processes = nodeProcesses): Promise<string[]> {
  const understood = await understoodAt(repo, ref, processes);
  const here = namesUnderstood(await readFile(join(repo, ONE_WAY_CHANGES_FILE), 'utf8'));
  if (here.every((name) => understood.includes(name))) return [];
  const db = await open();
  try {
    return await whyNotBack(oneWayChanges(db), understood);
  } finally {
    await db.close();
  }
}

export function releaseAsked(args: readonly string[]): string {
  const [ref, ...more] = args;
  if (ref === undefined || more.length > 0) throw new Error(`can-go-back.ts takes the one release root would move to, and was given ${args.join(' ') || 'none'}`);
  return ref;
}

export async function answered(asked: Promise<string[]>, out: { write(text: string): unknown }, program: { exitCode?: string | number | null | undefined }): Promise<void> {
  const reasons = await asked;
  if (reasons.length === 0) return;
  out.write(`${reasons.join('\n')}\n`);
  program.exitCode = CANNOT_GO_BACK;
}

type Connecting = RootsData & Pick<Database, 'init'>;

export function rootsData(env: Parameters<typeof databaseSettingsFrom>[0], make: (settings: DatabaseSettings) => Connecting = createDatabase): () => Promise<RootsData> {
  return async () => {
    const db = make(databaseSettingsFrom(env));
    await db.init();
    return db;
  };
}

export async function ask(args: readonly string[], repo: string, open: () => Promise<RootsData>, out: { write(text: string): unknown }, program: { exitCode?: string | number | null | undefined }, processes: Processes = nodeProcesses): Promise<void> {
  await answered(whyNotBackTo(releaseAsked(args), repo, open, processes), out, program);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  dotenv.config({ path: resolve(fileURLToPath(import.meta.url), '../../../.env'), quiet: true });
  await ask(process.argv.slice(2), REPO, rootsData(process.env), process.stdout, process).catch(failedStep('can-go-back'));
}
