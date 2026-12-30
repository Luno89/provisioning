import dotenv from 'dotenv';
import { createDatabase, type Database, type DatabaseSettings } from '../platform/index.js';
import { prepareProviderLink, SecurityEvents } from '../accounts/index.js';
import { exitCodeOf, onItsDatabase, startedAs, type CommandEnd } from './database-command.js';

const USAGE = 'usage: npm run accounts -w apps/backend -- prepare-provider-link <user-id> <email>';

export async function runAccounts(
  env: Readonly<Record<string, string | undefined>>,
  args: readonly string[],
  say: (line: string) => void,
  open: (settings: DatabaseSettings) => Pick<Database, 'accounts' | 'transaction' | 'init' | 'close'> = createDatabase,
): Promise<CommandEnd> {
  const [command, userId, given, ...more] = args;
  if (command !== 'prepare-provider-link' || !userId || !given || more.length > 0) return { code: 2, why: USAGE };
  return onItsDatabase(env, open, async (db) => {
    const email = await prepareProviderLink({ store: db.accounts, security: new SecurityEvents({ db }) }, userId, given);
    say(`${userId} is now ${email}, confirmed, with no provider linked: the next Google, GitHub or OpenID sign-in that says ${email} is verified joins it. Root emails the person what changed.`);
    return { code: 0 };
  });
}

if (startedAs(import.meta.url, process.argv)) process.exitCode = await exitCodeOf(runAccounts, process, console, dotenv);
