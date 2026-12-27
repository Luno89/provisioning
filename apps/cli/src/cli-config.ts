import { chmod, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import type { CliPerson, CliTokens } from '@koala/engine-core/cli-client';
import { writePrivate } from '@koala/engine-core/files';

export interface CliConfig {
  rootUrl: string;
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  person: CliPerson;
  koalaId?: string | undefined;
}

export const settingsFolderOf = (env: NodeJS.ProcessEnv, home: string): string => path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'koala');

export const cliConfigFile = (folder: string): string => path.join(folder, 'cli.json');

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

const isSignIn = (saved: unknown): saved is CliConfig => {
  const held = saved as Partial<Record<keyof CliConfig, unknown>> | null;
  const person = held?.person as Partial<Record<keyof CliPerson, unknown>> | null | undefined;
  return isText(held?.rootUrl) && isText(held.accessToken) && isText(held.refreshToken) && typeof held.expiresAtMs === 'number'
    && isText(person?.id) && isText(person.email) && (held.koalaId === undefined || isText(held.koalaId));
};

const parsed = (raw: string): unknown => {
  try {
    return JSON.parse(raw) as unknown;
  } catch (err) {
    return err;
  }
};

export async function loadCliConfig(folder: string): Promise<CliConfig | undefined> {
  const file = cliConfigFile(folder);
  const raw = await readFile(file, 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return undefined;
    throw new Error(`${file} could not be read: ${err.message}`);
  });
  if (raw === undefined) return undefined;
  const saved = parsed(raw);
  if (!isSignIn(saved)) throw new Error(`${file} is not a sign-in the CLI can read: delete it and run koala login`);
  return saved;
}

export async function settingsFolderReady(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await chmod(folder, 0o700);
}

export async function saveCliConfig(folder: string, config: CliConfig): Promise<void> {
  await settingsFolderReady(folder);
  await writePrivate(cliConfigFile(folder), `${JSON.stringify(config, null, 2)}\n`);
}

export const clearCliConfig = (folder: string): Promise<void> => rm(cliConfigFile(folder), { force: true });

export const configFromTokens = (rootUrl: string, tokens: CliTokens, koalaId?: string | undefined): CliConfig => ({
  rootUrl,
  accessToken: tokens.accessToken,
  refreshToken: tokens.refreshToken,
  expiresAtMs: tokens.expiresAtMs,
  person: tokens.person,
  ...(koalaId ? { koalaId } : {}),
});
