import { fileURLToPath } from 'node:url';
import { databaseSettingsFrom, type Database, type DatabaseSettings } from '../platform/index.js';

export interface CommandEnd { code: number; why?: string }

export type Command = (env: Readonly<Record<string, string | undefined>>, args: readonly string[], say: (line: string) => void) => Promise<CommandEnd>;

export interface Printing { log: (line: string) => void; error: (line: string) => void }

export interface SettingsFile { config: (from: { path: string; quiet: boolean }) => unknown }

export const startedAs = (moduleUrl: string, argv: readonly string[]): boolean => argv[1] !== undefined && fileURLToPath(moduleUrl) === argv[1];

export async function exitCodeOf(command: Command, program: Pick<NodeJS.Process, 'env' | 'argv'>, printing: Printing, settings: SettingsFile): Promise<number> {
  settings.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });
  const { code, why } = await command(program.env, program.argv.slice(2), printing.log);
  if (why) printing.error(why);
  return code;
}

export async function onItsDatabase<Db extends Pick<Database, 'init' | 'close'>>(
  env: Readonly<Record<string, string | undefined>>,
  open: (settings: DatabaseSettings) => Db,
  work: (db: Db) => Promise<CommandEnd>,
): Promise<CommandEnd> {
  try {
    const db = open(databaseSettingsFrom(env));
    try {
      await db.init();
      return await work(db);
    } finally {
      await db.close();
    }
  } catch (err) {
    return { code: 1, why: (err as Error).message };
  }
}
