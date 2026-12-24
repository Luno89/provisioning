import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CliTokens } from '@koala/engine-core/cli-client';

// The sign-in a person has made with the CLI: their root token, kept with its
// refresh, and the Koala the CLI is pointed at. It lives at ~/.config/koala/cli.json,
// mode 0600, so only the person can read the tokens that stand for them.

export interface CliConfig {
  rootUrl: string;
  accessToken: string;
  idToken: string;
  refreshToken: string;
  /** When the access token runs out, in milliseconds since the epoch. */
  expiresAtMs: number;
  /** The Koala the CLI is pointed at (for `use`): its own client, the one root addresses it by. */
  koalaId?: string | undefined;
  /** The address the Koala is reached at, for `use`, if any. */
  koala?: string | undefined;
}

export const cliConfigFile = (env: NodeJS.ProcessEnv = process.env): string =>
  env.KOALA_CLI_CONFIG ?? path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'koala', 'cli.json');

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

const CORRUPT = (file: string): Error => new Error(`${file} is not the sign-in it should be; run koala logout and sign in again`);

export async function loadCliConfig(env: NodeJS.ProcessEnv = process.env): Promise<CliConfig | undefined> {
  const file = cliConfigFile(env);
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`${file} could not be read: ${(err as NodeJS.ErrnoException).message}`);
  }
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    throw CORRUPT(file);
  }
  if (typeof saved !== 'object' || saved === null) throw CORRUPT(file);
  const record = saved as Record<string, unknown>;
  const rootUrl = text(record.rootUrl);
  const accessToken = text(record.accessToken);
  const idToken = text(record.idToken);
  const refreshToken = text(record.refreshToken);
  const expiresAtMs = typeof record.expiresAtMs === 'number' ? record.expiresAtMs : undefined;
  if (!rootUrl || !accessToken || !idToken || !refreshToken || expiresAtMs === undefined) throw CORRUPT(file);
  const koala = text(record.koala);
  const koalaId = text(record.koalaId);
  return { rootUrl, accessToken, idToken, refreshToken, expiresAtMs, ...(koalaId ? { koalaId } : {}), ...(koala ? { koala } : {}) };
}

export async function saveCliConfig(config: CliConfig, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const file = cliConfigFile(env);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}

export async function clearCliConfig(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  await rm(cliConfigFile(env), { force: true });
}

/** Fold the tokens a sign-in returned into the settings the CLI keeps. */
export const configFromTokens = (rootUrl: string, tokens: CliTokens, kept: { koalaId?: string | undefined; koala?: string | undefined } = {}): CliConfig => ({
  rootUrl,
  accessToken: tokens.accessToken,
  idToken: tokens.idToken,
  refreshToken: tokens.refreshToken,
  expiresAtMs: tokens.expiresAtMs,
  ...(kept.koalaId ? { koalaId: kept.koalaId } : {}),
  ...(kept.koala ? { koala: kept.koala } : {}),
});
