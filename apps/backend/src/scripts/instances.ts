import dotenv from 'dotenv';
import { createDatabase, type Database, type DatabaseSettings } from '../platform/index.js';
import { removeKoalaRecords } from '../instances/index.js';
import { exitCodeOf, onItsDatabase, startedAs, type CommandEnd } from './database-command.js';

const USAGE = 'usage: npm run instances -w apps/backend -- list | remove <id> (a Koala is added only by putting it on one of its owner\'s machines)';

export async function instancesCommand(db: Pick<Database, 'instances' | 'accounts'>, args: readonly string[], say: (line: string) => void): Promise<number> {
  const [command, ...rest] = args;
  if (command === 'list') {
    const all = await db.instances.getInstances();
    if (all.length === 0) say('no instances registered');
    for (const instance of all) say(`${instance.id}\t${instance.ownerId}\t${instance.url}`);
    return 0;
  }
  if (command === 'remove' && rest.length === 1) {
    const removed = await removeKoalaRecords(db, rest[0]!);
    say(`removed ${rest[0]}: ${JSON.stringify(removed)}`);
    return 0;
  }
  say(USAGE);
  return 2;
}

export async function runInstances(
  env: Readonly<Record<string, string | undefined>>,
  args: readonly string[],
  say: (line: string) => void,
  open: (settings: DatabaseSettings) => Pick<Database, 'instances' | 'accounts' | 'init' | 'close'> = createDatabase,
): Promise<CommandEnd> {
  return onItsDatabase(env, open, async (db) => ({ code: await instancesCommand(db, args, say) }));
}

if (startedAs(import.meta.url, process.argv)) process.exitCode = await exitCodeOf(runInstances, process, console, dotenv);
